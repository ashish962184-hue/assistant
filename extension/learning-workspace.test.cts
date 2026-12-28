const { test }=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {parseHTML}=require('linkedom');
function harness(reply,html='workspace.html'){
    const {document,window:domWindow}=parseHTML(fs.readFileSync(__dirname+'/'+html,'utf8'));
    let sequence=0; const timers=new Map(); const delays=[]; const requests=[];
    const listeners=new Map();
    const ctx=vm.createContext({document,window:{
        setTimeout(fn,delay){const id=++sequence;timers.set(id,fn);delays.push(delay);return id},
        clearTimeout(id){timers.delete(id)},
        addEventListener(type,fn){listeners.set(type,[...(listeners.get(type)||[]),fn]);},
    },chrome:{runtime:{sendMessage:async req=>{requests.push(req);return await reply(req)}}},
    navigator:{clipboard:{writeText:async()=>{}}},console});
    vm.runInContext(fs.readFileSync(__dirname+'/workspace.js','utf8'),ctx);
    return {document,domWindow,requests,delays,timers,
        by:id=>document.getElementById('workspace-'+id),
        fireWindow:(type)=>{for(const fn of listeners.get(type)||[])fn();},
        tick(){let entry=timers.entries().next().value;if(entry){timers.delete(entry[0]);entry[1]();}},
        flush:()=>new Promise(resolve=>setImmediate(resolve))};
}

test('general question is explicit, local-only by default, and renders untrusted provider text as text',async()=>{
    const h=harness(async()=>({ok:true,data:{answer:'<img src=x onerror=hack()>',provider:'Fixture'}}));
    h.by('question').value='Explain a queue';
    h.by('ask').click();
    await h.flush();
    assert.equal(h.requests.length,1);
    assert.equal(h.requests[0].path,'/ask');
    assert.equal(h.requests[0].body.question,'Explain a queue');
    assert.equal(!!h.requests[0].body.allow_cloud,false);
    assert.equal(h.by('answer').textContent,'<img src=x onerror=hack()>');
    assert.equal(h.by('answer').querySelectorAll('img').length,0);
    assert.match(h.by('answer-status').textContent,/Not independently verified/);
});

test('discard does not launch duplicate requests or display stale results',async()=>{
    let resolve;
    const h=harness(()=>new Promise(r=>{resolve=r}));
    h.by('question').value='A question';
    h.by('ask').click();
    h.by('discard').click();
    h.by('ask').click();
    assert.equal(h.requests.length,1);
    resolve({ok:true,data:{answer:'Discarded'}});
    await h.flush();
    assert.equal(h.by('answer').textContent,'');
    assert.match(h.by('answer-status').textContent,/Response discarded/);
    assert.equal(h.by('ask').disabled,false);
});

test('code preview uses fixed declared rate and respects pause, resume, stop and restart',()=>{
    const h=harness(async()=>({ok:false}));
    h.by('speed').value='30';h.by('source').value='ab🙂';
    h.by('start').click();
    assert.equal(h.delays.at(-1),400);
    assert.equal(h.by('output').value,'');
    h.tick();assert.equal(h.by('output').value,'a');
    h.by('pause').click();assert.equal(h.timers.size,0);h.tick();
    assert.equal(h.by('output').value,'a');
    h.by('speed').value='60';
    h.by('pause').click();assert.equal(h.delays.at(-1),200);
    h.tick();h.tick();
    assert.equal(h.by('output').value,'ab🙂');
    assert.match(h.by('preview-status').textContent,/Preview complete/);
    h.by('start').click();h.tick();h.by('stop').click();h.tick();
    assert.equal(h.by('output').value,'a');assert.equal(h.timers.size,0);
    assert.match(h.by('preview-status').textContent,/Preview stopped/);
    assert.ok(h.by('output').hasAttribute('readonly'));
});
test('glass mode retains visible assistant identity and keyboard restores normal',()=>{
    const h=harness(async()=>({ok:false}));
    h.by('theme').click();assert.equal(h.document.body.classList.contains('glass'),true);
    assert.match(h.by('mode').textContent,/Assistant visible/);
    const event=new h.domWindow.Event('keydown',{bubbles:true,cancelable:true});event.altKey=true;event.shiftKey=true;event.code='KeyG';
    h.document.dispatchEvent(event);
    assert.equal(h.document.body.classList.contains('glass'),false);
    assert.match(h.by('mode').textContent,/Normal appearance.*Assistant visible/);
});
test('toolbar popup exposes the same controls inline and pauses preview when its view is hidden',async()=>{
    const h=harness(async()=>({ok:true,data:{answer:'fixture answer',provider:'fixture'}}),'popup.html');
    assert.equal(h.by('pane-ask').hidden,false);
    assert.equal(h.by('pane-code').hidden,true);
    h.by('question').value='What is a queue?';h.by('ask').click();await h.flush();
    assert.equal(h.requests.length,1);assert.equal(h.by('answer').textContent,'fixture answer');
    h.by('view-code').click();
    assert.equal(h.by('pane-ask').hidden,true);assert.equal(h.by('pane-code').hidden,false);
    h.by('source').value='abcdef';h.by('start').click();h.tick();
    assert.equal(h.by('output').value,'a');
    h.by('view-ask').click();h.tick();
    assert.equal(h.by('output').value,'a');assert.equal(h.timers.size,0);
    assert.match(h.by('preview-status').textContent,/Preview paused/);
    h.by('view-code').click();assert.equal(h.by('pause').textContent,'Resume');
    h.by('stop').click();assert.match(h.by('preview-status').textContent,/Preview stopped/);
    h.by('theme').click();assert.match(h.by('mode').textContent,/Glass appearance.*Assistant visible/);
});

test('code preview clamps 10-60 WPM speed and auto-pauses when hidden or closed',()=>{
    const h=harness(async()=>({ok:false}),'popup.html');
    h.by('view-code').click();
    h.by('speed').value='5';
    h.by('speed').dispatchEvent(new h.domWindow.Event('input',{bubbles:true}));
    assert.equal(h.by('rate').textContent,'10 WPM');
    h.by('source').value='abcde';
    h.by('start').click();
    assert.equal(h.delays.at(-1),1200);
    h.tick();
    assert.equal(h.by('output').value,'a');
    Object.defineProperty(h.document,'hidden',{value:true,configurable:true});
    h.document.dispatchEvent(new h.domWindow.Event('visibilitychange'));
    assert.equal(h.timers.size,0);
    assert.match(h.by('preview-status').textContent,/Preview paused/);
    assert.equal(h.by('pause').textContent,'Resume');
    h.by('pause').click();
    assert.equal(h.timers.size,1);
    h.fireWindow('pagehide');
    assert.equal(h.timers.size,0);
    assert.match(h.by('preview-status').textContent,/Preview paused/);
});

test('math, code explanation, and backend unavailable errors render honestly in popup workspace',async()=>{
    const h=harness(async(req)=>{
        if(req.body.question.includes('17 * 13')) return {ok:true,data:{answer:'221',provider:'Local Ollama (qwen2.5:3b)'}};
        if(req.body.question.includes('reduce')) return {ok:true,data:{answer:'Accumulates values into one result.',provider:'Local Ollama (qwen2.5:3b)'}};
        return {ok:false,status:503,data:{detail:{message:'No configured provider returned an answer.',attempted_providers:['Local Ollama (qwen2.5:3b)']}}};
    },'popup.html');
    h.by('question').value='Compute 17 * 13';
    h.by('ask').click();await h.flush();
    assert.equal(h.by('answer').textContent,'221');
    assert.equal(h.by('copy').disabled,false);
    h.by('question').value='Explain Array.reduce';
    h.by('ask').click();await h.flush();
    assert.equal(h.by('answer').textContent,'Accumulates values into one result.');
    h.by('question').value='Offline check';
    h.by('ask').click();await h.flush();
    assert.equal(h.by('answer').textContent,'');
    assert.equal(h.by('copy').disabled,true);
    assert.match(h.by('answer-status').textContent,/Tried: Local Ollama/);
});

test('default 36 WPM speed delivers average human typing pace (180 chars/min = 333.33 ms/char)',()=>{
    for (const html of ['popup.html','workspace.html']) {
        const h=harness(async()=>({ok:false}),html);
        assert.equal(h.by('speed').value,'36');
        assert.equal(h.by('rate').textContent,'36 WPM');
        const snippet='for i in range:';
        assert.equal(snippet.length,15);
        h.by('source').value=snippet;
        h.by('start').click();
        let totalMs=0;
        while (h.timers.size) {
            const delay=h.delays.at(-1);
            assert.ok(Math.abs(delay - 12000/36) < 0.01);
            totalMs+=delay;
            h.tick();
        }
        assert.equal(h.by('output').value,snippet);
        assert.ok(Math.abs(totalMs - 5000) < 0.05);
        const measuredWpm=(snippet.length/5)/(totalMs/60000);
        assert.ok(Math.abs(measuredWpm - 36) < 0.01);
    }
    const fallback=harness(async()=>({ok:false}),'popup.html');
    fallback.by('speed').value='';
    fallback.by('speed').dispatchEvent(new fallback.domWindow.Event('input',{bubbles:true}));
    assert.equal(fallback.by('rate').textContent,'36 WPM');
});
