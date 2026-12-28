const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const vm = require('node:vm');
const fs = require('node:fs');
const source = name => fs.readFileSync(`${__dirname}/${name}`, 'utf8');

test('question matching tolerates title spacing but rejects different questions', () => {
    const { batch } = fixture();
    const selected = { title: 'Sum of Squares from M to N - 2', listUrl: 'https://learning.ccbp.in/problems-set', questionUrl: '/question/second' };
    const question = { type: 'code', title: 'Sum of Squares from M to N–2' };
    assert.equal(batch.matchesQuestion(question, selected, 'https://learning.ccbp.in/question/second'), true);
    assert.equal(batch.matchesQuestion(question, selected, 'https://learning.ccbp.in/question/first'), false);
    assert.equal(batch.matchesQuestion({ ...question, title: 'Sum of Squares from M to N - 3' }, selected, 'https://learning.ccbp.in/question/second'), false);
});

test('row arrow SVG labels are excluded from question titles', () => {
    const { document, batch } = fixture();
    const row = document.body.children[1];
    row.querySelector('button').innerHTML = '<svg><title>Open question</title></svg>';
    assert.equal(batch.rows(document)[0].title, 'Easy Sum');
});

test('batch matching ignores list difficulty suffixes while retaining question numbers', () => {
    const { batch } = fixture();
    const selected = { title: 'Parsing Datetime Easy', listUrl: 'https://learning.ccbp.in/problems-set' };
    assert.equal(batch.matchesQuestion({ type: 'code', title: 'Parsing Datetime' }, selected, 'https://learning.ccbp.in/question/date'), true);
    assert.equal(batch.matchesQuestion({ type: 'code', title: 'Parsing Datetime - 2' }, selected, 'https://learning.ccbp.in/question/date'), false);
});

test('actual CCBP missing difficulty dash is metadata, never part of selected title', () => {
    const { document, batch } = fixture();
    document.body.innerHTML = '<div data-testid="question-list-question"><span title="Parsing Datetime"><mark>Parsing Datetime</mark></span><span data-testid="question-difficulty">-</span><div><span data-testid="question-status-text">In Progress</span></div><div><svg></svg></div></div>';
    const selected = batch.rows(document)[0];
    assert.equal(selected.title, 'Parsing Datetime');
    assert.equal(batch.matchesQuestion({type:'code', title:'Parsing Datetime'}, {...selected,listUrl:'https://learning.ccbp.in/problems-set'}, 'https://learning.ccbp.in/question/date'), true);
    document.querySelector('span[title]').setAttribute('title', 'Datetime - 2');
    assert.equal(batch.rows(document)[0].title, 'Datetime - 2');
});

test('confirms only the save-code-before-leaving dialog', () => {
    const { document, batch } = fixture();
    const modal = document.createElement('div');
    modal.innerHTML = '<p>Do you want to save code before leaving?</p><button>NO</button><button>YES</button>';
    document.body.appendChild(modal);
    assert.equal(batch.getSaveBeforeLeaving(document), modal.lastElementChild);
    modal.querySelector('p').textContent = 'Delete this question?';
    assert.equal(batch.getSaveBeforeLeaving(document), null);
});

for (const accepted of [false, true]) {
    test(`direct Start solves the open question without returning to the list (old accepted result=${accepted})`, async () => {
        const content = source('content.js');
        const start = content.indexOf('    async function startPracticeAutomation(');
        const end = content.indexOf('    async function requestPracticeAnswer(', start);
        let solves=0, batches=0, resultReads=0;
        const location = { origin: 'https://learning.ccbp.in', href: 'https://learning.ccbp.in/question/example', pathname: '/question/example' };
        const question={type:'code',title:'Most Frequent Element',signature:'current-question',language:'cpp'};
        const automation={runId:0,running:false,processed:new Set(),error:'Previous Back button error'};
        const adapter={id:'semantic-mcq',isComplete:()=>false};
        const context = vm.createContext({ document: {}, location, automation,
            window: { location, BrowserAssistantCoding: { getResult: () => {resultReads++;return accepted ? 'passed' : null;} } },
            getAutomationContext:()=>({mode:'FULL',target:{id:'ccbp-learning-practice'}}),getAutomationAdapter:()=>adapter,
            automationPolicy:{canExecute:()=>true},getAuthorizedQuestion:()=>question,
            updateAutomationUI(){},waitWhilePaused:async()=>automation.running,
            startCodingBatch:async()=>{batches++;},
            runCodingAutomation:async(found,runId)=>{
                assert.equal(found,question);assert.equal(runId,automation.runId);
                assert.equal(automation.running,true);assert.equal(automation.error,'');
                solves++;automation.running=false;automation.state='COMPLETED';
            } });
        vm.runInContext(content.slice(start, end), context);
        await context.startPracticeAutomation();
        assert.equal(solves,1);assert.equal(batches,0);assert.equal(resultReads,0);
        assert.equal(automation.state,'COMPLETED');
    });
}

test('Start on the problem list still begins the filtered batch',async()=>{
    const content=source('content.js');
    let batches=0;
    const location={origin:'https://learning.ccbp.in',pathname:'/problems-set/'};
    const context=vm.createContext({window:{location},startCodingBatch:async()=>{batches++;}});
    vm.runInContext(content.slice(content.indexOf('    async function startPracticeAutomation('),content.indexOf('    async function requestPracticeAnswer(')),context);
    await context.startPracticeAutomation();assert.equal(batches,1);
});

function fixture() {
    const { document, window } = parseHTML(`<html><body>
        <div><span>Hello World</span><span>Easy</span><span>Solved</span><button>→</button></div>
        <div><span>Easy Sum</span><span>Easy</span><span>Not Attempted</span><button>→</button></div>
        <div><span>Hard task</span><span>Hard</span><span>In Progress</span><button>→</button></div>
        <label><input type="checkbox">Not Attempted</label>
        <footer><span>1 TO 50 OF 1561</span><button>1</button><button>2</button><button disabled aria-label="Next">›</button></footer>
    </body></html>`);
    window.Element.prototype.getClientRects = () => [{}];
    const context = vm.createContext({ window: {}, document, URL });
    vm.runInContext(source('coding-batch.js'), context);
    return { document, batch: context.window.BrowserAssistantCodingBatch };
}

test('list chooses Not Attempted and In Progress, skips Solved, and preserves titles', () => {
    const { document, batch } = fixture();
    const rows = batch.rows(document);
    assert.equal(rows.length, 2); assert.equal(rows[0].title, 'Easy Sum');
    assert.equal(rows[1].title, 'Hard task');
    assert.equal(batch.nextPage(document).textContent, '2');
    assert.equal(batch.pageRange(document).total, 1561);
});

test('last page has no enabled next action', () => {
    const { document, batch } = fixture();
    document.querySelector('footer span').textContent = '1551 TO 1561 OF 1561';
    assert.equal(batch.nextPage(document), null);
});

test('course filter enables other courses before excluding DSA, without changing status', () => {
    const { document, batch } = fixture();
    const filters = document.createElement('section');
    filters.innerHTML = '<label><input type="checkbox" id="foundation">Programming Foundations</label><label><input type="checkbox" id="dsa">Data Structures &amp; Algorithms</label><label><input type="checkbox" id="static">Build Your Own Static Website</label>';
    document.body.appendChild(filters);
    const dsa = document.querySelector('#dsa'); dsa.checked = true;
    assert.equal(batch.courseFilterStep(document).control.id, 'foundation');
    document.querySelector('#foundation').checked = true;
    assert.equal(batch.courseFilterStep(document).control.id, 'static');
    document.querySelector('#static').checked = true;
    assert.equal(batch.courseFilterStep(document).control.id, 'dsa');
    dsa.checked = false;
    assert.equal(batch.courseFilterStep(document).ready, true);
    filters.remove();
    assert.ok(batch.courseFilterStep(document).error);
});

test('plain div/span pagination advances via delegated click', () => {
    const { document, batch } = fixture();
    const footer = document.querySelector('footer');
    footer.innerHTML = '<span>1 TO 50 OF 1561</span><div id="pager"><div><span>1</span></div><div><span>2</span></div><div><span>3</span></div><span>...</span><span>32</span></div>';
    let clicked = null;
    document.querySelector('#pager').addEventListener('click', event => { clicked = event.target.textContent; });
    const next = batch.nextPage(document);
    assert.ok(next); next.click(); assert.equal(clicked, '2');
});

test('numeric problem content is not mistaken for pagination', () => {
    const { document, batch } = fixture();
    document.querySelector('footer').innerHTML = '<span>1 TO 50 OF 1561</span>';
    const row = document.createElement('div');
    row.innerHTML = '<span>Question number</span><span>1</span><span>2</span>';
    document.body.appendChild(row);
    assert.equal(batch.nextPage(document), null);
});

test('disabled plain pager targets are not clicked', () => {
    const { document, batch } = fixture();
    document.querySelector('footer').innerHTML = '<span>1 TO 50 OF 1561</span><div><span>1</span><div aria-disabled="true"><span>2</span></div></div>';
    assert.equal(batch.nextPage(document), null);
});

for (const pass of [true, false]) {
    test(`batch opens an unattempted question and ${pass ? 'persists list return after passing' : 'does not advance after failure'}`, async () => {
        const sourceCode = source('content.js');
        const code = sourceCode.slice(sourceCode.indexOf('    const CODING_BATCH_KEY'), sourceCode.indexOf('    async function startPracticeAutomation'));
        const store = new Map(); let navigated = null, backClicks = 0;
        const automation = { runId: 0 };
        const location = { origin: 'https://learning.ccbp.in', href: 'https://learning.ccbp.in/problems-set', pathname: '/problems-set', assign: url => { navigated = url; } };
        const context = vm.createContext({
            URL, Date, location, automation, document: {}, isCollapsed: true, isHidden: true, selectedTab: 'auto',
            directRun: null,
            root: {style: {}},
            sessionStorage: { setItem: (key, value) => store.set(key, value), getItem: key => store.get(key), removeItem: key => store.delete(key) },
            getAutomationContext: () => ({ mode: 'FULL', target: { id: 'ccbp-learning-practice' } }),
            automationPolicy: { canExecute: () => true }, render() {}, updateAutomationUI() {},
            stopAutomation: state => { automation.running = false; automation.state = state; },
            normalizeAutomationText: text => text,
            waitWhilePaused: async () => automation.running,
            getAuthorizedQuestion: () => ({ type: 'code', text: 'Easy Sum: print the sum' }),
            runCodingAutomation: async () => { if (pass) automation.completed++; else automation.running = false; return pass; },
            window: { BrowserAssistantCoding: { getDetectionError: () => '' }, BrowserAssistantCodingBatch: {
                pageRange: () => ({ start: 1, end: 50, total: 50 }),
                getBackControl: () => ({ click: () => { backClicks++; location.pathname = '/problems-set'; } }),
                pageKey: () => 'list', nextPage: () => null,
                rows: () => [{ title: 'Easy Sum', action: { click: () => { location.pathname = '/question/one'; } } }],
            } },
        });
        vm.runInContext(code, context);
        await context.startCodingBatch();
        assert.equal(context.selectedTab, 'qa');
        assert.equal(context.isCollapsed, false);
        assert.equal(context.root.style.display, 'block');
        const saved = JSON.parse(store.get('browserAssistantCodingBatch'));
        assert.equal(navigated, null);
        assert.equal(backClicks, pass ? 1 : 0);
        assert.equal(saved.phase, pass ? 'list' : 'busy');
        assert.equal(saved.completed, pass ? 1 : 0);
    });
}

test('uses Question Bank header Back, ignoring unrelated buttons', () => {
    const { document, batch } = fixture();
    const header = document.createElement('div');
    header.innerHTML = '<button aria-label="Back"><svg></svg></button><h2>QUESTION BANK</h2>';
    document.body.prepend(header);
    const back = batch.getBackControl(document, 'https://learning.ccbp.in/problems-set');
    assert.equal(back, header.querySelector('button'));
});

test('unlabelled Question Bank arrow uses its clickable wrapper', () => {
    const { document, batch } = fixture();
    const header = document.createElement('div');
    header.innerHTML = '<div id="back"><svg></svg></div><span>QUESTION BANK</span>';
    document.body.prepend(header);
    assert.equal(batch.getBackControl(document, 'https://learning.ccbp.in/problems-set'), header.querySelector('#back'));
});

test('no header Back does not fall back to an unrelated row arrow', () => {
    const { document, batch } = fixture();
    assert.equal(batch.getBackControl(document, 'https://learning.ccbp.in/problems-set'), null);
});

test('course coding practice list detects -/- and Not Attempted rows, skips 10/10 solved rows, and completes cleanly', async () => {
    const { document, window } = parseHTML(`<html><body>
        <header><span>Coding Practice | Determinants and Inverses - Implementation</span></header>
        <div><span>QUESTION</span><span>DIFFICULTY</span><span>TESTCASES PASSED</span><span>SCORE</span></div>
        <div class="row" id="r1"><span>Determinant of a 3x3 Matrix using Cofactors</span><span>Easy</span><span>10/10</span><span>Latest Attempt : 10/10</span><span>100/100</span></div>
        <div class="row" id="r2"><span>Determinant of a 3x3 Matrix using Row Reduction</span><span>Easy</span><span>-/-</span><span>-/100</span><button>→</button></div>
        <div class="row" id="r3"><span>Check Invertibility and Compute the Inverse</span><span>Easy</span><span>• Not Attempted</span><button aria-label="Bookmark">☆</button><button id="open-r3">→</button></div>
    </body></html>`);
    window.Element.prototype.getClientRects = () => [{}];
    const batchContext = vm.createContext({ window: {}, document, URL });
    vm.runInContext(source('coding-batch.js'), batchContext);
    const batchApi = batchContext.window.BrowserAssistantCodingBatch;
    assert.equal(batchApi.isCoursePracticeList(document), true);
    const detected = batchApi.rows(document);
    assert.deepEqual(Array.from(detected, r => r.title), [
        'Determinant of a 3x3 Matrix using Row Reduction',
        'Check Invertibility and Compute the Inverse',
    ]);
    assert.equal(detected[1].action.id, 'open-r3');

    const header = document.createElement('div');
    header.innerHTML = '<button id="cp-back"><svg></svg></button><span>Coding Practice | Determinants and Inverses - Implementation</span>';
    document.body.prepend(header);
    assert.equal(batchApi.getPracticeHeaderBack(document), header.querySelector('#cp-back'));
    assert.equal(batchApi.getBackControl(document, ''), header.querySelector('#cp-back'));
});

test('starting on a course coding practice question advances to the next unsolved question and completes the practice', async () => {
    const sourceCode = source('content.js');
    const batchSlice = sourceCode.slice(sourceCode.indexOf('    const CODING_BATCH_KEY'), sourceCode.indexOf('    async function startPracticeAutomation'));
    const startSlice = sourceCode.slice(sourceCode.indexOf('    async function startPracticeAutomation('), sourceCode.indexOf('    async function requestPracticeAnswer('));
    const store = new Map();
    const solved = [];
    const clicks = [];
    let screen = 'question1';
    const location = { origin: 'https://learning.ccbp.in', href: 'https://learning.ccbp.in/question/q1', pathname: '/question/q1' };
    const automation = { runId: 0, running: false, processed: new Set() };
    let now = 0;
    const context = vm.createContext({
        URL, Date: { now: () => now }, setTimeout: (fn, ms) => { now += ms; fn(); }, location, automation, document: {}, isCollapsed: true, isHidden: true, selectedTab: 'auto',
        directRun: null, root: { style: {} },
        sessionStorage: { setItem: (k, v) => store.set(k, v), getItem: k => store.get(k), removeItem: k => store.delete(k) },
        getAutomationContext: () => ({ mode: 'FULL', target: { id: 'ccbp-learning-practice' } }),
        getAutomationAdapter: () => ({ id: 'semantic-mcq', isComplete: () => false }),
        automationPolicy: { canExecute: () => true }, render() {}, updateAutomationUI() {},
        stopAutomation: state => { automation.running = false; automation.state = state; },
        normalizeAutomationText: text => text,
        waitWhilePaused: async () => automation.running,
        getAuthorizedQuestion: () => screen === 'question1'
            ? { type: 'code', title: 'Q1 Cofactors' }
            : screen === 'question2'
            ? { type: 'code', title: 'Q2 Row Reduction' }
            : null,
        runCodingAutomation: async q => {
            solved.push(q.title);
            automation.completed++;
            return true;
        },
        window: {
            location,
            BrowserAssistantCoding: { getDetectionError: () => '' },
            BrowserAssistantCodingBatch: {
                isCoursePracticeList: () => screen === 'list',
                pageRange: () => null,
                pageKey: () => screen,
                nextPage: () => null,
                getPracticeHeaderBack: () => (screen === 'question1' || screen === 'question2') ? { click: () => { clicks.push('back'); screen = 'list'; location.pathname = '/course'; location.href = 'https://learning.ccbp.in/course'; } } : null,
                getBackControl: () => ({ click: () => { clicks.push('back'); screen = 'list'; location.pathname = '/course'; location.href = 'https://learning.ccbp.in/course'; } }),
                rows: () => solved.includes('Q2 Row Reduction') ? [] : [{ title: 'Q2 Row Reduction', href: '/question/q2', action: { click: () => { clicks.push('open-q2'); screen = 'question2'; location.pathname = '/question/q2'; location.href = 'https://learning.ccbp.in/question/q2'; } } }],
                matchesQuestion: (q, batch) => Boolean(q?.type === 'code' && (!batch.title || q.title === batch.title)),
            },
        },
    });
    vm.runInContext(batchSlice, context);
    vm.runInContext(startSlice, context);
    await context.startPracticeAutomation();
    assert.deepEqual(solved, ['Q1 Cofactors', 'Q2 Row Reduction']);
    assert.deepEqual(clicks, ['back', 'open-q2', 'back']);
    assert.equal(automation.state, 'COMPLETED');
    assert.equal(automation.completed, 2);
});

test('Coding Practice header without pipe matches Back control and getNext detects Next beside Run/Submit', async () => {
    const { document, window } = parseHTML(`<html><body>
        <header><button id="cp-plain-back"><svg></svg></button><span>Coding Practice</span></header>
        <div id="bar"><button>Run</button><button disabled>Submit</button><button id="next-q">Next</button></div>
        <div id="other"><a href="/next">Next</a></div>
    </body></html>`);
    window.Element.prototype.getClientRects = () => [{}];
    const batchCtx = vm.createContext({ window: {}, document, URL });
    vm.runInContext(source('coding-batch.js'), batchCtx);
    const batchApi = batchCtx.window.BrowserAssistantCodingBatch;
    assert.equal(batchApi.getPracticeHeaderBack(document), document.getElementById('cp-plain-back'));
    assert.equal(batchApi.getBackControl(document, ''), document.getElementById('cp-plain-back'));

    document.getElementById('other').innerHTML = '';
    const codingCtx = vm.createContext({ window: {}, document });
    vm.runInContext(source('coding-automation.js'), codingCtx);
    assert.equal(codingCtx.window.BrowserAssistantCoding.getNext(document), document.getElementById('next-q'));
});

test('starting on Accepted Submissions tab with Next advances directly to next coding question', async () => {
    const sourceCode = source('content.js');
    const batchSlice = sourceCode.slice(sourceCode.indexOf('    const CODING_BATCH_KEY'), sourceCode.indexOf('    async function startPracticeAutomation'));
    const startSlice = sourceCode.slice(sourceCode.indexOf('    async function startPracticeAutomation('), sourceCode.indexOf('    async function requestPracticeAnswer('));
    const store = new Map();
    const solved = [];
    const clicks = [];
    let screen = 'q1-submissions';
    const location = { origin: 'https://learning.ccbp.in', href: 'https://learning.ccbp.in/question/q1', pathname: '/question/q1' };
    const automation = { runId: 0, running: false, processed: new Set() };
    let now = 0;
    const context = vm.createContext({
        URL, Date: { now: () => now }, setTimeout: (fn, ms) => { now += ms; fn(); }, location, automation, document: {}, isCollapsed: true, isHidden: true, selectedTab: 'auto',
        directRun: null, root: { style: {} },
        sessionStorage: { setItem: (k, v) => store.set(k, v), getItem: k => store.get(k), removeItem: k => store.delete(k) },
        getAutomationContext: () => ({ mode: 'FULL', target: { id: 'ccbp-learning-practice' } }),
        getAutomationAdapter: () => ({ id: 'semantic-mcq', isComplete: () => false }),
        automationPolicy: { canExecute: () => true }, render() {}, updateAutomationUI() {},
        stopAutomation: state => { automation.running = false; automation.state = state; },
        normalizeAutomationText: text => text,
        waitWhilePaused: async () => automation.running,
        getAuthorizedQuestion: () => screen === 'q2-description' ? { type: 'code', title: 'Q2 Same Tree' } : null,
        runCodingAutomation: async q => {
            solved.push(q.title);
            automation.completed++;
            screen = 'q2-accepted';
            return true;
        },
        window: {
            location,
            BrowserAssistantCoding: {
                getDetectionError: () => '',
                getResult: () => (screen === 'q1-submissions' || screen === 'q2-accepted') ? 'passed' : null,
                getNext: () => screen === 'q1-submissions' ? { click: () => { clicks.push('next'); screen = 'q2-description'; location.pathname = '/question/q2'; location.href = 'https://learning.ccbp.in/question/q2'; } } : null,
                getDescriptionTab: () => null,
            },
            BrowserAssistantCodingBatch: {
                isCoursePracticeList: () => false,
                pageRange: () => null,
                pageKey: () => screen,
                nextPage: () => null,
                getPracticeHeaderBack: () => ({ click: () => { clicks.push('back'); screen = 'course-home'; location.pathname = '/course'; location.href = 'https://learning.ccbp.in/course'; } }),
                getBackControl: () => ({ click: () => { clicks.push('back'); screen = 'course-home'; location.pathname = '/course'; location.href = 'https://learning.ccbp.in/course'; } }),
                matchesQuestion: (q, batch) => Boolean(q?.type === 'code' && (!batch.title || q.title === batch.title)),
            },
        },
    });
    vm.runInContext(batchSlice, context);
    vm.runInContext(startSlice, context);
    await context.startPracticeAutomation();
    assert.deepEqual(solved, ['Q2 Same Tree']);
    assert.deepEqual(clicks, ['next', 'back']);
    assert.equal(automation.state, 'COMPLETED');
});
