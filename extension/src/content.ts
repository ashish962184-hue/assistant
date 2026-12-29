// Browser Assistant Content Script v3.0 — High Accuracy Edition

function mountJournalCountdown(signal: AbortSignal) {
    const storage = chrome.storage.local;
    const badge = document.createElement('div');
    badge.id = 'assistant-journal-countdown-badge';
    const shadow = badge.attachShadow({mode: 'closed'});
    const style = document.createElement('style');
    style.textContent = 'button{pointer-events:auto;margin-left:8px;padding:0 5px;border:0;border-radius:999px;background:rgba(128,128,128,.22);color:inherit;font:inherit;line-height:1.2;cursor:pointer}button:hover{background:rgba(128,128,128,.38)}';
    const clock = document.createElement('span');
    clock.setAttribute('role', 'timer');
    const dismissButton = document.createElement('button');
    dismissButton.type = 'button';
    dismissButton.setAttribute('aria-label', 'Dismiss journal timers');
    dismissButton.title = 'Dismiss journal timers (already completed)';
    dismissButton.textContent = '×';
    shadow.append(style, clock, dismissButton);
    let timers: AssistantJournalTimer[] = [];
    let tick: number | undefined;
    let revision = 0;

    function getVisibleTimers() {
        const now = Date.now();
        const path = location.pathname.replace(/\/$/, '');
        const aurora = location.origin === 'https://sidus.net' || location.origin === 'https://www.sidus.net';
        return timers.filter(timer => timer.deadline > now
            && (!aurora || (path.startsWith('/modules/reflective-journal/') && timer.path !== path)));
    }

    function getCountdownLabel() {
        const now = Date.now();
        const visible = getVisibleTimers();
        if (!visible.length) return '';
        const times = visible.map(timer => {
            const seconds = Math.ceil((timer.deadline - now) / 1000);
            return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
        });
        return `${times.length === 1 ? 'Journal time left' : 'Journal times left'} ≈ ${times.join(' · ')}`;
    }

    dismissButton.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        const paths = getVisibleTimers().map(timer => timer.path);
        timers = [];
        renderCountdown();
        void chrome.runtime.sendMessage({action: 'dismissJournalCountdowns', paths}).catch(() => {});
    });

    function renderCountdown() {
        window.clearTimeout(tick);
        if (signal.aborted) return;
        const label = getCountdownLabel();
        if (!label) badge.remove();
        else {
            clock.textContent = label;
            if (!badge.isConnected) document.body.appendChild(badge);
        }
        if (label && !document.hidden) tick = window.setTimeout(renderCountdown, 1000);
    }

    async function refreshCountdown() {
        const request = ++revision;
        try {
            const next = await chrome.runtime.sendMessage<AssistantMessage, AssistantJournalTimer[]>({action: 'journalCountdowns'});
            if (request !== revision || signal.aborted) return;
            timers = Array.isArray(next) ? next : [];
            renderCountdown();
        } catch { /* Reloading the extension can invalidate the old tab context. */ }
    }

    const onStorageChange = (changes: Record<string, chrome.storage.StorageChange>) => {
        if (Object.keys(changes).some(key => key.startsWith('assistantJournalTimer') || key.startsWith('assistantJournalConfirmed:'))) {
            void refreshCountdown();
        }
    };
    storage.onChanged.addListener(onStorageChange);
    document.addEventListener('visibilitychange', renderCountdown, {signal});
    signal.addEventListener('abort', () => {
        window.clearTimeout(tick);
        storage.onChanged.removeListener(onStorageChange);
        badge.remove();
    }, {once: true});
    void refreshCountdown();
    return {badge, getCountdownLabel};
}

(function () {
    // Abort on pages without a body (about:blank, PDFs, XML docs, etc.)
    if (!document.body || document.getElementById('assistant-root')) return;
    const extensionVersion = chrome.runtime.getManifest().version;

    const lifecycle = new AbortController();
    const pendingTimeouts = new Set<number>();
    const scheduleTimeout = window.setTimeout.bind(window);
    let disposed = false;
    const setTimeout = (fn, delay) => {
        if (disposed) return 0;
        const id = scheduleTimeout(() => {pendingTimeouts.delete(id); if (!disposed) fn();},delay);
        pendingTimeouts.add(id);
        return id;
    };
    const navigationCleanup = [];

    console.log("Browser Assistant v" + extensionVersion + " loaded.");

    const SERVER = 'http://localhost:8000';

    const root = document.createElement('div');
    root.id = 'assistant-root';
    root.dataset.build = extensionVersion;
    root.classList.add('assistant-panel-initializing');
    document.body.appendChild(root);
    const journalCountdown = ['http:', 'https:'].includes(location.protocol)
        ? mountJournalCountdown(lifecycle.signal) : null;
    const journalCountdownBadge = journalCountdown?.badge;
    journalCountdownBadge?.classList.add('assistant-panel-initializing');

    // ── Move panel ───────────────────────────────────────────────────────────
    // Drag the header to put the panel anywhere on the current page. The saved
    // location is restored after a refresh on that site.
    const POSITION_KEY = 'browserAssistantPosition';
    let dragState: { dragging: boolean; moved: boolean; collapsedBadge?: boolean; startX: number; startY: number; origX: number; origY: number } = { dragging: false, moved: false, startX: 0, startY: 0, origX: 0, origY: 0 };
    let suppressNextClick = false;

    function clampPanelPosition(x, y) {
        const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
        const viewportHeight = document.documentElement.clientHeight || window.innerHeight;
        return {
            x: Math.max(12, Math.min(viewportWidth - root.offsetWidth - 12, x)),
            y: Math.max(12, Math.min(viewportHeight - root.offsetHeight - 12, y)),
        };
    }

    function setPanelPosition(x, y) {
        const position = clampPanelPosition(x, y);
        root.style.right = 'auto';
        root.style.bottom = 'auto';
        root.style.left = `${position.x}px`;
        root.style.top = `${position.y}px`;
        return position;
    }

    function restorePanelPosition() {
        try {
            const saved = JSON.parse(localStorage.getItem(POSITION_KEY));
            if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
                requestAnimationFrame(() => setPanelPosition(saved.x, saved.y));
            }
        } catch { /* Position persistence is optional. */ }
    }

    function initDrag() {
        root.addEventListener('pointerdown', (event) => {
            // The expanded panel moves by its header; the collapsed round badge
            // itself is also draggable.
            const isHeader = (event.target as Element).closest('.assistant-header');
            const isCollapsedBadge = (event.target as Element).closest('.assistant-tab.collapsed');
            if ((!isHeader && !isCollapsedBadge) || ((event.target as Element).closest('button') && !isCollapsedBadge)) return;
            const rect = root.getBoundingClientRect();
            dragState = {
                dragging: true,
                moved: false,
                collapsedBadge: Boolean(isCollapsedBadge),
                startX: event.clientX,
                startY: event.clientY,
                origX: rect.left,
                origY: rect.top,
            };
            root.setPointerCapture?.(event.pointerId);
            root.classList.add('assistant-dragging');
            event.preventDefault();
        });

        root.addEventListener('pointermove', (event) => {
            if (!dragState.dragging) return;
            if (Math.abs(event.clientX - dragState.startX) > 4 || Math.abs(event.clientY - dragState.startY) > 4) {
                dragState.moved = true;
            }
            setPanelPosition(
                dragState.origX + event.clientX - dragState.startX,
                dragState.origY + event.clientY - dragState.startY,
            );
        });

        const stopDragging = (event: PointerEvent) => {
            if (!dragState.dragging) return;
            suppressNextClick = dragState.moved;
            dragState.dragging = false;
            root.classList.remove('assistant-dragging');
            try {
                const rect = root.getBoundingClientRect();
                localStorage.setItem(POSITION_KEY, JSON.stringify({ x: rect.left, y: rect.top }));
            } catch { /* Position persistence is optional. */ }
            // Some browsers do not emit a click after a pointer drag. Clear the
            // guard shortly afterwards so the user's next deliberate click on
            // the badge always opens the panel.
            if (suppressNextClick) {
                setTimeout(() => { suppressNextClick = false; }, 250);
            }
            // Pointer capture retargets the eventual click to the root, so a
            // stationary badge press must open here rather than lose its click.
            if (event.type === 'pointerup' && !dragState.moved && dragState.collapsedBadge) openPanel();
            scheduleSurfaceTones();
        };
        root.addEventListener('pointerup', stopDragging);
        root.addEventListener('pointercancel', stopDragging);
        root.addEventListener('click', (event) => {
            if (!suppressNextClick) return;
            suppressNextClick = false;
            event.preventDefault();
            event.stopImmediatePropagation();
        }, true);
        window.addEventListener('resize', () => {
            const rect = root.getBoundingClientRect();
            if (root.style.left && root.offsetWidth) setPanelPosition(rect.left, rect.top);
        }, {signal:lifecycle.signal});
    }

    initDrag();
    restorePanelPosition();

    // ── Backdrop tone ────────────────────────────────────────────────────────
    // Surfaces are transparent, so the ink follows whatever sits behind them:
    // dark text on light pages, light text on dark pages.
    function parseLuminance(color: string) {
        const match = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/.exec(color);
        if (!match) return null;
        let alpha = match[4] === undefined ? 1 : parseFloat(match[4]);
        if (match[4]?.endsWith('%')) alpha /= 100;
        if (alpha < 0.4) return null;
        const channel = (value: string) => {
            const v = Number(value) / 255;
            return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * channel(match[1]) + 0.7152 * channel(match[2]) + 0.0722 * channel(match[3]);
    }

    function backdropLuminance(x: number, y: number) {
        const stack = document.elementsFromPoint(x, y).filter(element =>
            !element.closest?.('#assistant-root, #assistant-journal, #assistant-journal-countdown-badge, #assistant-automation-notice'));
        for (const element of stack) {
            let node: Element | null = element;
            while (node) {
                const style = getComputedStyle(node);
                const luminance = parseLuminance(style.backgroundColor);
                if (luminance !== null) return luminance;
                // Photographic or painted backgrounds cannot be sampled safely.
                if (style.backgroundImage && style.backgroundImage !== 'none') return null;
                if (node === document.body || node === document.documentElement) break;
                node = node.parentElement;
            }
        }
        return null;
    }

    function applySurfaceTone(element: HTMLElement) {
        const rect = element.getBoundingClientRect();
        if (rect.width < 24 || rect.height < 24) return;
        const samples: number[] = [];
        for (const fx of [0.25, 0.5, 0.75]) {
            for (const fy of [0.25, 0.5, 0.75]) {
                const luminance = backdropLuminance(rect.left + rect.width * fx, rect.top + rect.height * fy);
                if (luminance !== null) samples.push(luminance);
            }
        }
        // Without a readable backdrop assume a light page, the common case here.
        const luminance = samples.length ? samples.reduce((sum, value) => sum + value, 0) / samples.length : 1;
        element.dataset.tone = luminance < 0.18 ? 'dark' : 'light';
    }

    let toneTimer: number | undefined;
    function scheduleSurfaceTones() {
        if (toneTimer !== undefined) return;
        // Coalesce scroll bursts, then measure once the page settles.
        toneTimer = window.setTimeout(() => {
            toneTimer = undefined;
            document.querySelectorAll<HTMLElement>('#assistant-root, #assistant-journal, #assistant-journal-countdown-badge')
                .forEach(applySurfaceTone);
        }, 120);
    }

    window.addEventListener('scroll', scheduleSurfaceTones, {capture: true, passive: true, signal: lifecycle.signal});
    window.addEventListener('resize', scheduleSurfaceTones, {signal: lifecycle.signal});
    scheduleSurfaceTones();

    const panelResizeObserver = new ResizeObserver(() => {
        if (!root.style.left || !root.offsetWidth || dragState.dragging) return;
        const { left, top } = root.getBoundingClientRect();
        const { x, y } = clampPanelPosition(left, top);
        if (left !== x || top !== y) setPanelPosition(left, top);
    });
    panelResizeObserver.observe(root);
    lifecycle.signal.addEventListener('abort', () => panelResizeObserver.disconnect(), { once: true });

    let isCollapsed = true;
    // Scan type and visible tab are intentionally separate. Switching away
    // from QA Control must never stop an authorized automation run.
    let selectedMode = 'auto'; // 'auto', 'mcq', 'aptitude', 'code'
    let selectedTab = 'auto'; // 'auto', 'mcq', 'aptitude', 'code', 'qa'
    let isMinimalMode = false;
    let isStealthMode = false;
    let isPanicHidden = false;
    let capturePromptText = '';
    let captureLanguage = '';
    let automationSpeed: 'human' | 'present' | 'instant' =
        typeof chrome?.storage?.local?.get === 'function' ? 'human' : 'present';
    let lastResultSummary = "";
    let isHidden = true;
    let serverOnline = null; // null = unknown, true/false = checked
    let backendVersion = '';
    let isScanning = false;
    let extensionAlive = true; // false after extension reload invalidates context
    let historyItems = [];
    let isHistoryOpen = false;
    const automationPolicy = window.BrowserAssistantAutomationPolicy;
    const automation: AssistantAutomationState = {
        state: 'IDLE', running: false, paused: false, runId: 0,
        processed: new Set(), completed: 0, error: '', currentSignature: '', oneShot: false, selectOnly: false,
    };
    const directRunKey = 'browserAssistantDirectRun';
    let directRun: {
        id: string; type: string; url: string; started_at: string; ended_at: string | null;
        total: number | null; completed: number; failed: number; status: string; revision: number;
    } | null = null;
    let directRunStarting = false;
    let noticeTimer: number;
    let automationNotice = '';
    // Shift+3 finishes with the answer ticked but unsubmitted; this custom
    // message replaces the generic "Automation completed." for that run.
    const SELECT_ONLY_NOTICE = 'Answer selected. Shift+3 did not click Submit.';
    let oneShotRunNotice: string | null = null;
    try {
        const saved = JSON.parse(sessionStorage.getItem(directRunKey) || 'null');
        if (saved?.status === 'Running' && new URL(saved.url).origin === location.origin
            && Date.now() - Date.parse(saved.started_at) < 8 * 60 * 60 * 1000) directRun = saved;
    } catch { /* The shortcut still works when storage is unavailable. */ }

    let panelToken = '';
    let floatingMinimal = false;
    const panelControlSelector = 'button,select,textarea,input,summary';
    const panelControls = new WeakMap<Element, string>();
    const panelDocumentId = crypto.randomUUID();
    let panelControlId = 0;

    function setDetachedPanel(token: string) {
        if (token && !panelToken) {
            floatingMinimal = isMinimalMode;
            isMinimalMode = false;
            openPanel();
        } else if (!token && panelToken) {
            isMinimalMode = floatingMinimal;
        }
        panelToken = token;
        root.classList.toggle('assistant-detached', Boolean(token));
        journalCountdownBadge?.classList.toggle('assistant-detached', Boolean(token));
    }

    function panelSnapshot() {
        const copy = root.cloneNode(true) as HTMLElement;
        const copies = copy.querySelectorAll(panelControlSelector);
        root.querySelectorAll<HTMLElement>(panelControlSelector).forEach((control, index) => {
            let id = panelControls.get(control);
            if (!id) {
                id = panelDocumentId + ':' + ++panelControlId;
                panelControls.set(control, id);
            }
            const clone = copies[index];
            clone.setAttribute('data-panel-control', id);
            if (control instanceof HTMLTextAreaElement) clone.textContent = control.value;
            if (control instanceof HTMLInputElement) clone.setAttribute('value', control.value);
            if (control instanceof HTMLSelectElement) {
                clone.querySelectorAll('option').forEach((option, optionIndex) => {
                    option.toggleAttribute('selected', control.options[optionIndex].selected);
                });
            }
        });
        return {ok: true, html: copy.innerHTML, countdown: journalCountdown?.getCountdownLabel() || '', notice: automationNotice};
    }

    function panelAction(request: AssistantMessage) {
        if (request.operation === 'vision') {void visionScan(); return {ok: true};}
        if (request.operation === 'automation') {toggleDirectAutomation(); return {ok: true};}
        if (request.operation === 'single') {startSingleQuestionAutomation(); return {ok: true};}
        if (request.operation === 'selectOnly') {startSelectAnswerAutomation(); return {ok: true};}
        if (request.operation === 'journal') {
            if (window.BrowserAssistantJournal?.matches()) void window.BrowserAssistantJournal.start();
            return {ok: true};
        }
        const control = [...root.querySelectorAll<HTMLElement>(panelControlSelector)]
            .find(element => panelControls.get(element) === request.panelControl);
        if (!control || control.closest('[hidden]') || control.matches(':disabled')) {
            return {error: 'The panel changed. Try the control again.'};
        }
        if (request.operation === 'click' && control.matches('button,summary')) {
            control.click();
        } else if (request.operation === 'value' && typeof request.value === 'string' && request.value.length <= 20000
            && (control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement || control instanceof HTMLInputElement)) {
            if (control instanceof HTMLSelectElement && ![...control.options].some(option => option.value === request.value)) {
                return {error: 'That choice is no longer available.'};
            }
            control.value = request.value;
            control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? 'change' : 'input', {bubbles: true}));
        } else {
            return {error: 'Unsupported panel control.'};
        }
        return {ok: true};
    }

    async function syncDetachedPanel() {
        const previous = panelToken;
        try {
            const result = await chrome.runtime.sendMessage({action: 'panel:target-status'});
            if (typeof result?.token === 'string' && panelToken === previous && result.token !== previous) {
                setDetachedPanel(result.token);
            }
        } catch { /* The toolbar can reconnect after a reload. */ }
        finally {
            root.classList.remove('assistant-panel-initializing');
            journalCountdownBadge?.classList.remove('assistant-panel-initializing');
        }
    }
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) void syncDetachedPanel();
    }, {signal: lifecycle.signal});

    const updateListener = (request, sender, sendResponse) => {
        if (request.action?.startsWith('assistantPanel')) {
            if (sender.id !== chrome.runtime.id || sender.tab) return false;
            if (request.action === 'assistantPanelPing') sendResponse({ok: true});
            if (request.action === 'assistantPanelSnapshot' && typeof request.token === 'string' && request.token) {
                if (panelToken !== request.token) setDetachedPanel(request.token);
                sendResponse(panelSnapshot());
            }
            if (panelToken && request.token === panelToken) {
                if (request.action === 'assistantPanelDetach') {setDetachedPanel(''); sendResponse({ok: true});}
                if (request.action === 'assistantPanelAction') sendResponse(panelAction(request));
            }
            return false;
        }
        const busy = automation.running || isScanning || dragState.dragging || Boolean(window.BrowserAssistantJournalBusy)
            || Boolean(root.contains(document.activeElement) && document.activeElement?.matches('textarea,input,select,[contenteditable="true"]'));
        if (request.action === 'assistantUpdateStatus') {sendResponse({busy});return false;}
        if (request.action !== 'assistantPrepareUpdate') return false;
        if (busy) {sendResponse({ready:false});return false;}
        try {
            sessionStorage.setItem('browserAssistantReopenAfterUpdate', JSON.stringify({
                isCollapsed, isHidden, selectedTab, selectedMode,
            }));
        } catch {}
        disposed = true; extensionAlive = false; automation.runId++;
        lifecycle.abort();
        for (const cleanup of navigationCleanup) cleanup();
        for (const timer of pendingTimeouts) window.clearTimeout(timer);
        pendingTimeouts.clear(); root.remove();
        chrome.runtime.onMessage.removeListener(updateListener);
        sendResponse({ready:true});
        return false;
    };
    chrome.runtime.onMessage.addListener(updateListener);
    function requestWorkspaceUpdate() {
        if (!document.hidden && !disposed) void chrome.runtime.sendMessage({action:'checkWorkspaceUpdate'}).catch(() => {});
    }
    document.addEventListener('visibilitychange', requestWorkspaceUpdate, {signal:lifecycle.signal});
    window.addEventListener('focus', requestWorkspaceUpdate, {signal:lifecycle.signal});
    const workspaceUpdateTimer = window.setInterval(requestWorkspaceUpdate, 3000);
    lifecycle.signal.addEventListener('abort', () => window.clearInterval(workspaceUpdateTimer), {once: true});
    document.addEventListener('assistant-journal-update', updateAutomationUI, {signal:lifecycle.signal});
    document.addEventListener('assistant-journal-ready', () => {
        if (!window.BrowserAssistantJournal?.matches()) return;
        selectedTab = 'qa';
        openPanel('journal-ready');
    }, {signal:lifecycle.signal});

    function getAutomationContext() {
        const target = automationPolicy?.resolveTarget(window.location, document) || null;
        const pageType = target?.pageTypes?.[0] || null;
        const context: AssistantContext = {
            authorizationVerified: Boolean(target),
            target: target ? { ...target, authorized: true } : { authorized: false },
            page: { type: pageType, authorized: Boolean(target && pageType) },
        };
        context.mode = automationPolicy?.determineMode(context) || 'ASSIST';
        return context;
    }

    function getAutomationAdapter(context = getAutomationContext()) {
        return context.mode === 'FULL' ? automationPolicy?.getAdapter(context.target.adapter) || null : null;
    }

    function normalizeAutomationText(value) {
        return (value || '').replace(/\s+/g, ' ').trim();
    }

    function normalizeQuestionPrompt(value) {
        if (!value || !String(value).includes('\n')) return normalizeAutomationText(value);
        return String(value)
            .replace(/\r\n?/g, '\n')
            .replace(/ +\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }

    function questionSignature(questionText, options) {
        return `${normalizeAutomationText(questionText)}|${options.map(option => normalizeAutomationText(option.text)).join('|')}`;
    }

    function hasSameQuestionOptions(before, after) {
        if (!before || !after || before.options.length !== after.options.length) return false;
        if (normalizeAutomationText(before.identityText || before.text) !== normalizeAutomationText(after.identityText || after.text)) return false;
        return before.options.every((option, index) =>
            normalizeAutomationText(option.identityText || option.text) === normalizeAutomationText(after.options[index]?.identityText || after.options[index]?.text),
        );
    }

    function getAuthorizedQuestion(context = getAutomationContext()) {
        // The dashboard contains mentor feedback radios, not quiz answers.
        if (window.location.origin === 'https://learning.ccbp.in' && window.location.pathname === '/') return null;
        // Problem-list filters are checkboxes, not an MCQ question.
        if (window.location.pathname.replace(/\/$/, '') === '/problems-set') return null;
        const adapter = getAutomationAdapter(context);
        if (!adapter || !automationPolicy.canExecute('detect', context) || !automationPolicy.canExecute('read', context)) return null;
        const coding = window.BrowserAssistantCoding?.getQuestion(document);
        if (coding) {
            // CCBP re-renders description content while an answer is being
            // generated (images, examples and status UI can change). Its
            // CCBP's UUID route uniquely identifies the problem. Its title can
            // disappear when React replaces the description, so neither the
            // title nor a prefix of mutable example text is an identity there.
            const stableRoute = window.location.origin === 'https://learning.ccbp.in'
                && /^\/question\/[a-f0-9-]{36}\/?$/i.test(window.location.pathname);
            const identity = stableRoute ? '' : (normalizeAutomationText(coding.title)
                || normalizeAutomationText(coding.text).slice(0, 240));
            return { ...coding, signature: `code:${window.location.pathname}:${coding.language}:${identity}` };
        }
        const question = adapter.getQuestion(document);
        if (!question || !normalizeAutomationText(question.text)) return null;
        if (question.compoundQuestions) {
            return { ...question, signature: JSON.stringify([question.type,
                question.compoundSubmit ? question.compoundContext : '',
                question.compoundQuestions.map(group => [group.identityText || group.text, group.options.map(option => option.identityText || option.text)]),
            ]) };
        }
        if (question.type !== 'short-answer' && question.options.length < 2) return null;
        return { ...question, text: normalizeQuestionPrompt(question.text), options: question.options.map((option, index) => ({
            ...option, index, text: normalizeAutomationText(option.text),
        })), signature: questionSignature(question.identityText || question.text, question.options)
            + (window.BrowserAssistantQuestionVisuals?.nodes(question).length ? `|visual:${window.BrowserAssistantQuestionVisuals.fingerprint(question)}` : '') };
    }

    const AUTO_RESUME_KEY = 'browserAssistantResumeAuthorizedQa';

    function questionDetectionError() {
        const codingPage = window.location.origin === 'https://learning.ccbp.in'
            && /^\/question\//.test(window.location.pathname);
        if (codingPage) return window.BrowserAssistantCoding?.getDetectionError()
            || 'The coding question/editor has not finished loading.';
        return 'The question/options did not finish loading or could not be identified. Restart on the current question.';
    }

    async function waitForReadableQuestion(runId, timeoutMs = 15000) {
        let deadline: number | null = Date.now() + timeoutMs;
        while (automation.running && automation.runId === runId) {
            const pausedAt = Date.now();
            if (!(await waitWhilePaused(runId))) return null;
            if (deadline !== null) deadline += Date.now() - pausedAt;
            const context = getAutomationContext();
            if (context.mode !== 'FULL' || context.target.id !== automation.targetId) return null;
            if (context.target.id === 'ccbp-learning-practice' && getAutomationAdapter(context)?.isWaitingForInstructor?.(document)) {
                deadline = null;
                automation.state = 'WAITING_FOR_INSTRUCTOR'; updateAutomationUI();
                await new Promise(resolve => setTimeout(resolve, 250));
                continue;
            }
            deadline ??= Date.now() + timeoutMs;
            if (Date.now() >= deadline) return null;
            const question = getAuthorizedQuestion(context);
            if (question) return question;
            automation.state = 'WAITING_FOR_QUESTION'; updateAutomationUI();
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return null;
    }
    function isClassQuizRoute(pathname: string) {
        return /\/(?:[\w]+-)*quiz(?:\/|$)/i.test(pathname);
    }
    let lastObservedAutomationUrl = window.location.href;
    function revalidateAutomationAfterNavigation() {
        const currentUrl = window.location.href;
        const navigated = currentUrl !== lastObservedAutomationUrl;
        lastObservedAutomationUrl = currentUrl;
        if (navigated && automation.running) {
            const context = getAutomationContext();
            const instructorOpenedQuiz = automation.targetId === 'ccbp-learning-practice'
                && automation.state === 'WAITING_FOR_INSTRUCTOR' && isClassQuizRoute(window.location.pathname);
            if ((automation.pendingNavigation || instructorOpenedQuiz) && context.mode === 'FULL' && context.target.id === automation.targetId) {
                automation.pendingNavigation = false;
                updateAutomationUI();
                return;
            }
            stopAutomation('NAVIGATED');
            return;
        }
        if (!automation.running) {
            updateAutomationUI();
            return;
        }
        const context = getAutomationContext();
        if (context.mode !== 'FULL' || context.target.id !== automation.targetId) {
            stopAutomation('UNAUTHORIZED');
            return;
        }
        updateAutomationUI();
    }

    function watchSpaNavigation() {
        const check = () => setTimeout(revalidateAutomationAfterNavigation, 0);
        window.addEventListener('popstate', check, {signal:lifecycle.signal});
        window.addEventListener('hashchange', check, {signal:lifecycle.signal});
        for (const method of ['pushState', 'replaceState']) {
            const original = history[method];
            const wrapped = function (...args) {
                const result = original.apply(this, args);
                check();
                return result;
            };
            history[method] = wrapped;
            navigationCleanup.push(()=>{if(history[method]===wrapped)history[method]=original;});
        }
        const navigationTimer = setInterval(() => {
            if (window.location.href !== lastObservedAutomationUrl) revalidateAutomationAfterNavigation();
        }, 500);
        navigationCleanup.push(()=>clearInterval(navigationTimer));
    }
    watchSpaNavigation();

    function answerIndexesFromResult(results, question) {
        const raw = results?.[0]?.answer;
        if (!Array.isArray(results) || results.length !== 1 || (typeof raw !== 'string' && typeof raw !== 'number')) return [];
        const answer = String(raw).trim();
        if (!answer) return [];
        const normalize = value => value.trim().replace(/\r\n/g, '\n').replace(/(\d) +%/g, '$1%');
        const complexityKey = (value: string) => {
            const expression = value.trim().replace(/^\x60([^\x60\r\n]+)\x60$/, '$1').trim();
            return /^O[ \t]*\([A-Za-z0-9 \t+*/^().-]+\)$/.test(expression)
                ? expression.replace(/[ \t]+/g, ' ').replace(/ *([()+*/^.-]) */g, '$1') : '';
        };
        const matrixSyntax = /\\begin\{(?:[bpBvV]?matrix|smallmatrix)\}|\[\s*\[[^\[\]]+\](?:\s*,\s*\[[^\[\]]+\])*\s*\]/;
        const matrixQuestion = matrixSyntax.test(question.text ?? '') || question.options.some(option => matrixSyntax.test(option.text));
        const matrixKey = (value: string) => {
            const text = value.trim().replace(/^\${1,2}|\${1,2}$/g, '')
                .replace(/^\\[\[(]|\\[\])]$/g, '').trim()
                .replace(/\\left\s*([[({|])|\\right\s*([\])}|])/g, '$1$2')
                .replace(/\\[,;:!]/g, ' ').trim().replace(/−/g, '-');
            const latex = /^\\begin\{([bpBvV]?matrix|smallmatrix)\}([\s\S]*?)\\end\{\1\}$/.exec(text);
            const array = /^\[\s*(\[[^\[\]]+\](?:\s*,\s*\[[^\[\]]+\])*)\s*\]$/.exec(text);
            const rows = latex ? latex[2].split(/\\\\/).map(row => row.split('&'))
                : array ? [...array[1].matchAll(/\[([^\[\]]+)\]/g)].map(row => row[1].split(',')) : [];
            const cells = rows.map(row => row.map(cell => {
                const rawCell = cell.trim().replace(/^\+/, '');
                if (!/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(rawCell)) return '';
                const num = Number(rawCell);
                return Object.is(num, -0) ? '0' : String(num);
            }));
            return cells.length && cells.every(row => row.length === cells[0].length
                && row.every(cell => Boolean(cell))) ? JSON.stringify(cells) : '';
        };
        const mathOptionKey = (value: string) => {
            if (!value.trim()) return '';
            const subDigits = {'₀':'0','₁':'1','₂':'2','₃':'3','₄':'4','₅':'5','₆':'6','₇':'7','₈':'8','₉':'9'};
            let text = value.trim().replace(/^\${1,2}|\${1,2}$/g, '')
                .replace(/^\\[\[(]|\\[\])]$/g, '').trim()
                .replace(/\\left\s*([\[({|])|\\right\s*([\])}|])/g, '$1$2')
                .replace(/\\[,;:!]/g, ' ').trim().replace(/−/g, '-')
                .replace(/[₀-₉]/g, ch => subDigits[ch] || ch)
                .replace(/\\longrightarrow|\\rightarrow|\\to|⟶|→/g, '->')
                .replace(/\\(?:text|mathrm|mathbf|mathit)\{([^{}]*)\}/g, '$1')
                .replace(/\\times|\\cdot|×/g, '*');
            for (let pass = 0; pass < 3; pass++) {
                const updated = text
                    .replace(/\\(?:[dt]?frac)\{([^{}]+)\}\{([^{}]+)\}/g, '($1)/($2)')
                    .replace(/\\(?:[dt]?frac)([A-Za-z0-9])([A-Za-z0-9])/g, '($1)/($2)');
                if (updated === text) break;
                text = updated;
            }
            text = text.replace(/\(([A-Za-z0-9.+-]+)\)/g, '$1')
                .replace(/\(([A-Za-z0-9.+-]+\/[A-Za-z0-9.+-]+)\)/g, '$1')
                .replace(/\^\{([A-Za-z0-9.+-]+)\}/g, '^$1')
                .replace(/([A-Za-z])_\{([A-Za-z0-9+-]+)\}/g, '$1$2')
                .replace(/([A-Za-z])_([A-Za-z0-9])/g, '$1$2')
                .replace(/\s+/g, '')
                .replace(/([0-9)])\*(?=[A-Za-z(])|([A-Za-z])\*(?=[A-Za-z(])/g, '$1$2');
            return text;
        };
        const matchesOption = (option: string, candidate: string) => {
            if (normalize(option) === normalize(candidate)) return true;
            // Ordinary pages keep the printed label in the option text
            // ("C) 13", "3. 13", "Option C: 13"), while the model answers with
            // the bare value. Compare the label-free text as well.
            const printedLabel = /^\s*(?:option\s+|q(?:uestion)?\s*)?(?:[a-z]|\d{1,2})\s*[:.)-]\s+/i;
            const bare = (value: string) => value.replace(printedLabel, '').trim();
            const bareOption = bare(option);
            const bareCandidate = bare(candidate);
            if (bareOption && bareOption === bareCandidate) return true;
            const complexity = complexityKey(option);
            if (complexity && complexity === complexityKey(candidate)) return true;
            if (/[\\^_/*$=−×→⟶₀-₉]/.test(bareOption) || /[\\^_/*$=−×→⟶₀-₉]/.test(bareCandidate)) {
                const optMath = mathOptionKey(bareOption);
                if (optMath && optMath === mathOptionKey(bareCandidate)) return true;
            }
            const matrix = matrixQuestion && matrixKey(option);
            return Boolean(matrix && matrix === matrixKey(candidate));
        };
        const choices = question.selectionType === 'multiple'
            ? answer.split(/;\s*(?=(?:option\s+)?[a-z]\s*[:.)])/i) : [answer];
        const indexes = choices.map(choice => {
            const labeled = /^(?:option\s+)?([a-z])\s*[:.)]\s*(\S[\s\S]*)$/i.exec(choice.trim());
            if (labeled) {
                const index = labeled[1].toUpperCase().charCodeAt(0) - 65;
                const option = question.options[index];
                return option && matchesOption(option.text, labeled[2]) ? index : -1;
            }
            const matches = question.options.map((option, index) => matchesOption(option.text, choice) ? index : -1)
                .filter(index => index >= 0);
            return matches.length === 1 ? matches[0] : -1;
        });
        return indexes.includes(-1) || new Set(indexes).size !== indexes.length ? [] : indexes;
    }

    function updateAutomationUI() {
        if (disposed) return;
        updateDirectRun();
        void pushOverlayState();
        const status = document.getElementById('assistant-automation-status');
        const statusBadge = document.getElementById('assistant-automation-state');
        const page = document.getElementById('assistant-automation-page');
        const completed = document.getElementById('assistant-automation-completed');
        const question = document.getElementById('assistant-automation-question');
        const progress = document.getElementById('assistant-automation-progress');
        const latest = document.getElementById('assistant-automation-latest');
        const start = document.getElementById('assistant-auto-start-btn') as HTMLButtonElement;
        const pause = document.getElementById('assistant-auto-pause-btn') as HTMLButtonElement;
        const stop = document.getElementById('assistant-auto-stop-btn') as HTMLButtonElement;
        const single = document.getElementById('assistant-single-solve-btn') as HTMLButtonElement;
        const selectOnly = document.getElementById('assistant-select-answer-btn') as HTMLButtonElement;
        const backend = document.getElementById('assistant-backend-build');
        if (backend) {
            backend.hidden = !backendVersion || backendVersion === extensionVersion;
            backend.textContent = backend.hidden ? '' : `Backend ${backendVersion} is running. Restart the backend to load ${extensionVersion}.`;
        }
        const journal = window.BrowserAssistantJournal;
        if (journal?.matches()) {
            const current = journal.getState();
            journal.mount(document.getElementById('assistant-journal-slot'));
            if (status) status.textContent = `Build ${extensionVersion} · Reflective Journal · ${current.state}`;
            if (statusBadge) {statusBadge.textContent = current.state; statusBadge.dataset.state = current.state.toLowerCase();}
            if (page) page.textContent = 'Aurora · Reflective Journal';
            if (completed) completed.textContent = String(current.completed || 0);
            if (question) question.textContent = current.title || 'Select an ongoing reflective journal';
            if (progress) progress.textContent = `${current.completed || 0} / 1`;
            if (latest) {latest.textContent = current.message; latest.classList.remove('has-error');}
            if (start) {start.disabled = current.running; start.textContent = '▶ Start journal automation';}
            if (pause) {pause.disabled = !current.running || current.submitting; pause.textContent = current.paused ? 'Resume' : 'Pause';}
            if (stop) stop.disabled = !current.running;
            if (single) single.disabled = true;
            if (selectOnly) selectOnly.disabled = true;
            const diagnostic = document.getElementById('assistant-export-question-btn');
            if (diagnostic) diagnostic.hidden = true;
            return;
        }
        if (start) start.textContent = '▶ Start automation';
        const diagnostic = document.getElementById('assistant-export-question-btn');
        if (diagnostic) diagnostic.hidden = false;
        const context = getAutomationContext();
        const authorized = context.mode === 'FULL';
        const readableQuestion = authorized ? getAuthorizedQuestion(context) : null;
        const currentQuestion = automation.batch?.title
            || (automation.running && (!readableQuestion || readableQuestion.type === 'code') && automation.codingQuestionText)
            || readableQuestion?.text || '';
        const pageName = authorized ? context.target.id : window.location.hostname;
        const deferred = automation.deferredQuestions?.size ?? 0;
        if (status) {
            status.textContent = authorized
                ? `Build ${extensionVersion} · ${context.target.id}: ${automation.state} · Completed: ${automation.completed}${automation.error ? ` · ${automation.error}` : ''}`
                : `Assist Mode — ${window.location.origin} is not authorized by target policy.`;
        }
        if (statusBadge) {
            statusBadge.textContent = automation.state;
            statusBadge.dataset.state = automation.state.toLowerCase();
        }
        if (page) page.textContent = pageName;
        if (completed) completed.textContent = String(automation.completed);
        if (question) question.textContent = currentQuestion || '—';
        if (progress) progress.textContent = deferred ? `${automation.completed} completed · ${deferred} deferred` : `${automation.completed} / —`;
        if (latest) {
            const reviewing = ['WAITING_FOR_REVIEW', 'DEFERRING_QUESTION', 'REVIEW_NEEDED', 'WAITING_FOR_IDE', 'WAITING_FOR_IDE_GRADING'].includes(automation.state);
            latest.textContent = automation.error
                ? reviewing ? automation.error : `⚠ ${automation.error}`
                : authorized
                    ? `Current status: ${automation.state.replace(/_/g, ' ').toLowerCase()}.`
                    : 'Automation is available only on an authorized QA page.';
            latest.classList.toggle('has-error', Boolean(automation.error) && !reviewing);
        }
        if (start) start.disabled = !authorized || automation.running;
        if (pause) { pause.disabled = !automation.running; pause.textContent = automation.paused ? 'Resume' : 'Pause'; }
        if (stop) stop.disabled = !automation.running;
        if (single) single.disabled = !authorized || automation.running || !readableQuestion;
        if (selectOnly) selectOnly.disabled = !authorized || automation.running || !readableQuestion;
    }

    function pauseOrResumeAutomation() {
        if (window.BrowserAssistantJournal?.matches()) {window.BrowserAssistantJournal.pause(); updateAutomationUI(); return;}
        if (!automation.running) return;
        automation.paused = !automation.paused;
        automation.state = automation.paused ? 'PAUSED' : 'DETECTING';
        updateAutomationUI();
    }

    function stopAutomation(reason = 'STOPPED') {
        if (window.BrowserAssistantJournal?.matches()) {window.BrowserAssistantJournal.stop(); updateAutomationUI(); return;}
        try { sessionStorage.removeItem('browserAssistantCodingBatch'); } catch { /* Stop must work when site storage is blocked. */ }
        automation.batch = null;
        automation.codingQuestionText = '';
        automation.runId += 1;
        automation.running = false;
        automation.paused = false;
        automation.pendingNavigation = false;
        automation.oneShot = false;
        automation.selectOnly = false;
        automation.state = reason;
        if (reason === 'REVIEW_NEEDED') automation.error = 'Review deferred questions on the portal.';
        updateAutomationUI();
    }

    /** Shift+3: the verified selection is the deliverable; nothing is submitted. */
    function stopAfterSelectOnly() {
        automation.state = 'ANSWER_READY';
        updateAutomationUI();
        stopAutomation('COMPLETED');
    }

    async function waitWhilePaused(runId) {
        while (automation.running && automation.paused && automation.runId === runId) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return automation.running && automation.runId === runId;
    }

    async function waitForOptionSelection(question, index, runId) {
        const started = Date.now();
        let deadline = started + 2500;
        let settledSince = null;
        while (Date.now() < deadline && automation.running && automation.runId === runId) {
            if (!(await waitWhilePaused(runId))) return null;
            const context = getAutomationContext();
            if (context.mode !== 'FULL' || !automationPolicy.canExecute('validate', context)) return null;
            const fresh = getAuthorizedQuestion(context);
            // Never trust detached pre-click nodes, or confirmation on a
            // different question that arrived during an asynchronous render.
            if (fresh && !hasSameQuestionOptions(question, fresh)) return null;
            if (getAutomationAdapter(context)?.getSubmittedAdvance?.(document)) {
                return { ...(fresh || question), submitted: true };
            }
            const option = fresh?.options[index];
            const saving = option?.getSaveState?.() === 'saving' || getAutomationAdapter(context)?.isSaving?.(document);
            if (saving) {
                deadline = started + 30000;
                settledSince = null;
                automation.state = 'WAITING_FOR_SAVE'; updateAutomationUI();
            } else if (option && (option.isSelected?.() || option.input?.checked)) {
                if (settledSince === null) settledSince = Date.now();
                if (Date.now() - settledSince >= 150) return fresh;
            } else settledSince = null;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        return null;
    }

    async function waitForQuestionSubmit(question, runId, adapter, answerIndexes, answerText, linkedAnswers = null) {
        let deadline = Date.now() + 15000;
        while (Date.now() < deadline && automation.running && automation.runId === runId) {
            const pausedAt = Date.now();
            if (!(await waitWhilePaused(runId))) return null;
            deadline += Date.now() - pausedAt;
            const context = getAutomationContext();
            if (context.mode !== 'FULL' || context.target.id !== automation.targetId
                || getAutomationAdapter(context)?.id !== adapter.id
                || !automationPolicy.canExecute('submit', context)) {
                throw new Error('Target policy does not permit submission on this page.');
            }
            const fresh = getAuthorizedQuestion(context);
            if (fresh && fresh.signature !== question.signature) {
                throw new Error('Question changed before submission. No Submit was clicked.');
            }
            if (adapter.isSaving?.(document)) {
                automation.state = 'WAITING_FOR_SAVE'; updateAutomationUI();
            } else if (!linkedAnswers && adapter.getSubmittedAdvance?.(document)) {
                return { submitted: true };
            } else if (fresh) {
                if ((question.type === 'short-answer' && fresh.input?.value !== answerText)
                    || (linkedAnswers && !fresh.compoundQuestions.every((group, index) => linkedAnswerMatches(group, linkedAnswers[index])))
                    || (answerIndexes && !['short-answer', 'ordering'].includes(question.type)
                        && !selectionMatches(fresh, answerIndexes))) {
                    throw new Error('The selected answer changed while waiting. No Submit was clicked.');
                }
                const button = adapter.getSubmit(document, fresh);
                if (button?.isConnected && button.getClientRects().length && !button.disabled
                    && button.getAttribute('aria-disabled') !== 'true') return { button };
                automation.state = 'WAITING_FOR_SUBMIT'; updateAutomationUI();
            }
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        if (automation.running && automation.runId === runId) {
            throw new Error('The portal did not enable a unique Submit button within 15 seconds. The selected answer was kept.');
        }
        return null;
    }

    function selectionMatches(question, answerIndexes) {
        return question.options.every((option, index) =>
            Boolean(option.isSelected?.() || option.input?.checked) === answerIndexes.includes(index));
    }

    function linkedAnswerMatches(group, answer) {
        if (group.input) return !group.input.disabled && !group.input.readOnly && group.input.value === answer;
        return !group.options.some(option => option.disabled) && selectionMatches(group, [answer]);
    }

    function fillPracticeField(field, value) {
        const prototype = field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
    }

    async function waitForPracticeTransition(previousSignature, runId) {
        let deadline = Date.now() + 15000;
        while (Date.now() < deadline && automation.running && automation.runId === runId) {
            if (!(await waitWhilePaused(runId))) return false;
            const context = getAutomationContext();
            const adapter = getAutomationAdapter(context);
            if (context.mode !== 'FULL') return false;
            const blocked = adapter?.getBlockingReason?.(document);
            if (blocked) return { blocked };
            if (adapter?.isComplete(document)) return 'complete';
            if (adapter?.isWaitingForParticipants?.(document)) {
                deadline = Date.now() + 15000;
                automation.state = 'WAITING_FOR_CLASS'; updateAutomationUI();
                await new Promise(resolve => setTimeout(resolve, 250));
                continue;
            }
            const next = getAuthorizedQuestion(context);
            if (next && next.signature !== previousSignature
                && (previousSignature !== null || !adapter?.getSubmittedAdvance?.(document))) return 'next';
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return false;
    }

    async function submitCompletedQuiz(button, adapter, runId) {
        if (!automationPolicy.canExecute('submit', getAutomationContext())) return false;
        automation.state = 'SUBMITTING_QUIZ'; automation.pendingNavigation = true; updateAutomationUI();
        button.click();
        const deadline = Date.now() + 20000;
        let confirmed = false;
        while (Date.now() < deadline && automation.running && automation.runId === runId) {
            if (!(await waitWhilePaused(runId))) return false;
            const context = getAutomationContext();
            if (context.mode !== 'FULL' || getAutomationAdapter(context)?.id !== adapter.id) return false;
            if (adapter.isComplete(document)) return true;
            const confirmation = adapter.getQuizConfirmation?.(document);
            if (confirmation && !confirmed && automationPolicy.canExecute('submit', context)) {
                confirmed = true;
                confirmation.click();
            }
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return false;
    }

    async function waitForAdvanceOrTransition(previousSignature, runId, adapter) {
        let deadline = Date.now() + 15000;
        while (Date.now() < deadline && automation.running && automation.runId === runId) {
            if (!(await waitWhilePaused(runId))) return false;
            const context = getAutomationContext();
            if (context.mode !== 'FULL' || getAutomationAdapter(context)?.id !== adapter.id) return false;
            const blocked = adapter.getBlockingReason?.(document);
            if (blocked) return { blocked };
            if (adapter.isComplete(document)) return 'complete';
            const confirmation = adapter.getQuizConfirmation?.(document);
            if (confirmation) return { advance: confirmation, context };
            if (adapter.isWaitingForParticipants?.(document)) {
                deadline = Date.now() + 15000;
                automation.state = 'WAITING_FOR_CLASS'; updateAutomationUI();
                await new Promise(resolve => setTimeout(resolve, 250));
                continue;
            }
            const proceed = adapter.getCompletionProceed?.(document);
            if (proceed) return { proceed, context };
            const nextQuestion = getAuthorizedQuestion(context);
            if (nextQuestion && nextQuestion.signature !== previousSignature) return 'next';
            const advance = adapter.getAdvance?.(document);
            if (advance) return { advance, context };
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return false;
    }

    async function waitForNextPracticeQuestion(previousUrl, runId) {
        const deadline = Date.now() + 12000;
        while (Date.now() < deadline && automation.running && automation.runId === runId) {
            if (!(await waitWhilePaused(runId))) return false;
            const context = getAutomationContext();
            if (context.mode !== 'FULL' || context.target.id !== automation.targetId) return false;
            if (window.location.href !== previousUrl && getAuthorizedQuestion(context)) return true;
            await new Promise(resolve => setTimeout(resolve, 150));
        }
        return false;
    }

    function saveCourseResume(stage, context, details = {}) {
        try {
            sessionStorage.setItem(AUTO_RESUME_KEY, JSON.stringify({
                stage, targetId: context.target.id, createdAt: Date.now(), ...details,
            }));
        } catch { /* Resuming after a full page navigation is optional. */ }
    }

    async function waitForCourseAction(getAction, timeoutMs = 12000) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            const action = getAction();
            if (action) return action;
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        return null;
    }

    async function humanPacePause(runId: number, baseMs = 1800): Promise<boolean> {
        if (automationSpeed !== 'human') return true;
        const step = 150;
        let elapsed = 0;
        while (elapsed < baseMs) {
            if (!automation.running || automation.runId !== runId) return false;
            if (!(await waitWhilePaused(runId))) return false;
            await new Promise(resolve => setTimeout(resolve, Math.min(step, baseMs - elapsed)));
            elapsed += step;
        }
        return automation.running && automation.runId === runId;
    }

    async function writeCodeWithSpeed(
        selector: string | null,
        initialValue: string,
        targetCode: string,
        webProject: boolean,
        runId: number,
        active: () => boolean,
    ) {
        if (automationSpeed !== 'human' || webProject || typeof targetCode !== 'string' || targetCode.length <= 4) {
            return safeSendMessage({
                action: 'codingEditor',
                operation: webProject ? 'writeProject' : 'write',
                selector,
                expected: initialValue,
                value: targetCode,
            });
        }
        // Preserve all matching starter lines via LCS so existing code is never wiped out.
        const oldLines = initialValue.split('\n');
        const newLines = targetCode.split('\n');
        const m = oldLines.length;
        const n = newLines.length;
        const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
        const linesMatch = (a: string, b: string) => (a.trim() !== '' || b.trim() !== '') ? a.trim() === b.trim() : a === b;
        for (let i = m - 1; i >= 0; i--) {
            for (let j = n - 1; j >= 0; j--) {
                dp[i][j] = linesMatch(oldLines[i], newLines[j])
                    ? 1 + dp[i + 1][j + 1]
                    : Math.max(dp[i + 1][j], dp[i][j + 1]);
            }
        }
        type EditOp = { kind: 'keep' | 'del' | 'ins'; line: string };
        const ops: EditOp[] = [];
        let oi = 0, nj = 0;
        while (oi < m && nj < n) {
            if (linesMatch(oldLines[oi], newLines[nj])) {
                ops.push({ kind: 'keep', line: oldLines[oi] });
                oi++; nj++;
            } else if (dp[oi + 1][nj] >= dp[oi][nj + 1]) {
                ops.push({ kind: 'del', line: oldLines[oi] });
                oi++;
            } else {
                ops.push({ kind: 'ins', line: newLines[nj] });
                nj++;
            }
        }
        while (oi < m) ops.push({ kind: 'del', line: oldLines[oi++] });
        while (nj < n) ops.push({ kind: 'ins', line: newLines[nj++] });

        // Build active buffer: initially all 'keep' and 'del' lines, then apply 'del'/'ins' in order.
        const buffer: string[] = ops.filter(op => op.kind !== 'ins').map(op => op.line);
        let current = buffer.join('\n');
        let lineIdx = 0;

        for (const op of ops) {
            if (op.kind === 'keep') {
                lineIdx++;
                continue;
            }
            if (op.kind === 'del') {
                buffer.splice(lineIdx, 1);
                const nextValue = buffer.join('\n');
                if (nextValue !== current) {
                    const delRes = await safeSendMessage({
                        action: 'codingEditor', operation: 'write', selector, expected: current, value: nextValue,
                    });
                    if (!delRes?.ok) return delRes;
                    current = nextValue;
                }
                continue;
            }
            // Insert new line and type it 1 character at a time while all surrounding starter lines remain intact
            buffer.splice(lineIdx, 0, '');
            const fullLine = op.line;
            for (let c = 1; c <= fullLine.length; c++) {
                if (!active() || !(await waitWhilePaused(runId))) {
                    return { ok: false, error: 'Automation stopped during typing.' };
                }
                buffer[lineIdx] = fullLine.slice(0, c);
                const nextValue = buffer.join('\n');
                if (nextValue !== current) {
                    const stepRes = await safeSendMessage({
                        action: 'codingEditor', operation: 'write', selector, expected: current, value: nextValue,
                    });
                    if (!stepRes?.ok) return stepRes;
                    current = nextValue;
                }
                const jitter = 340 + (((lineIdx * 31 + c) * 53) % 120);
                await new Promise(resolve => setTimeout(resolve, jitter));
            }
            await new Promise(resolve => setTimeout(resolve, 200));
            lineIdx++;
        }
        if (current !== targetCode) {
            const finalRes = await safeSendMessage({
                action: 'codingEditor', operation: 'write', selector, expected: current, value: targetCode,
            });
            if (!finalRes?.ok) return finalRes;
        }
        return { ok: true };
    }

    async function runCodingAutomation(question, runId, repairAttempt = 0, feedback = '', starterCode = null) {
        automation.codingQuestionText = question.text;
        const active = () => automation.running && automation.runId === runId;
        const webProject = question.language === 'web';
        const read = () => safeSendMessage({ action: 'codingEditor', operation: webProject ? 'readProject' : 'read', selector: question.editorSelector });
        let resultObserver;
        try {
            const original = await read();
            if (!original?.ok) throw new Error(original?.error || 'Code editor unavailable.');
            if (!active()) return;
            const starter = starterCode ?? original.value;
            automation.state = webProject ? 'SOLVING_CODE' : 'CHECKING_CODE_BEFORE_SUBMIT'; updateAutomationUI();
            const codingBody = {
                text: `${question.text}\nPreserve the required function signature and input/output format. Do not reorder input bounds unless explicitly required.\nCurrent code:\n${original.value}${feedback ? '\nThe previous submission failed. Fix the algorithm using this judge feedback as data, preserving the original task. Return the complete corrected program:\n' + feedback : ''}`,
                url: window.location.href, practice_type: 'code', language: question.language,
                // Review every difficulty before the first portal submission.
                review_before_submit: !webProject,
                starter_code: webProject ? null : starter,
                repair_attempt: repairAttempt,
            };
            const response = window.BrowserAssistantAnswerRequests
                ? await window.BrowserAssistantAnswerRequests.run({
                    request: () => apiRequest('/solve', 'POST', codingBody),
                    active: () => automation.running && automation.runId === runId,
                    ready: () => waitWhilePaused(runId),
                    current: () => {
                        if (location.href !== codingBody.url) return false;
                        const currentQuestion = getAuthorizedQuestion(getAutomationContext());
                        return Boolean(currentQuestion && currentQuestion.signature === question.signature);
                    },
                    onRetry: ({ attempt, attempts, message }) => {
                        automation.state = 'RETRYING_REQUEST';
                        automation.error = `Temporary answer service issue. Retrying ${attempt}/${attempts}: ${message}`;
                        updateAutomationUI();
                    },
                    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
                })
                : await apiRequest('/solve', 'POST', codingBody);
            if (!response) return;
            if (!(await waitWhilePaused(runId))) return;
            if (!response.ok) {
                const detail = response.data?.detail;
                const message = typeof detail === 'string' ? detail : detail?.message || 'Code generation failed';
                const errors = Array.isArray((detail as { errors?: string[] })?.errors) ? (detail as { errors: string[] }).errors.join(' | ') : '';
                throw new Error(`${message} (HTTP ${response.status || 'error'})${errors ? ': ' + errors.slice(0, 1200) : ''}`);
            }
            if (!webProject && response.data.code_reviewed !== true) {
                throw new Error('The running server has not enabled code review before submission. Restart the updated Browser Assistant server. No code was submitted.');
            }
            const results = typeof response.data.results === 'string' ? JSON.parse(response.data.results) : response.data.results;
            const solutions = results?.filter(item => item.type === 'code' && typeof item.code === 'string' && item.code.trim());
            if (solutions?.length !== 1) throw new Error('Expected one complete coding solution.');
            const code = solutions[0].code;
            const context = getAutomationContext();
            if (!automationPolicy.canExecute('fill', context) || !automationPolicy.canExecute('validate', context)) throw new Error('Code filling or validation is disabled for this page.');
            const currentQuestion = getAuthorizedQuestion(context);
            if (!currentQuestion || currentQuestion.signature !== question.signature) throw new Error('The problem or language changed while generating code. Restart on the current question.');
            // React may replace the editor DOM while the AI request is in flight.
            // Rebind only after matching the question, then require unchanged code.
            question.editorSelector = currentQuestion.editorSelector;
            const refreshed = await read();
            if (!(await waitWhilePaused(runId))) return;
            if (!refreshed?.ok || refreshed.value !== original.value) throw new Error('Starter code changed while generating the solution. Restart to use the current code.');
            if (getAuthorizedQuestion()?.signature !== question.signature) throw new Error('Question changed before code insertion.');
            automation.state = 'FILLING_CODE'; updateAutomationUI();
            const filled = typeof writeCodeWithSpeed === 'function'
                ? await writeCodeWithSpeed(question.editorSelector, original.value, code, webProject, runId, active)
                : await safeSendMessage({ action: 'codingEditor', operation: webProject ? 'writeProject' : 'write', selector: question.editorSelector, expected: original.value, value: code });
            if (!active()) return;
            if (!filled?.ok) throw new Error(filled?.error || 'Code insertion failed.');
            if (typeof humanPacePause === 'function' && !(await humanPacePause(runId, 1500))) return;
            if (!(await waitWhilePaused(runId))) return;
            const verified = await read();
            if (!active()) return;
            const current = getAutomationContext();
            if (!verified?.ok || verified.value !== code || getAuthorizedQuestion(current)?.signature !== question.signature) throw new Error('Editor or question changed before submission.');
            const submit = window.BrowserAssistantCoding.getSubmit(document);
            if (!automationPolicy.canExecute('submit', current) || !submit) throw new Error('Code filled. No unique enabled Submit button found.');
            const previousResult = window.BrowserAssistantCoding.getResult(document);
            let resultChanged = false;
            if (webProject && typeof MutationObserver !== 'undefined') {
                const result = document.querySelector('#submitResultContainer');
                if (result?.parentElement) {
                    resultObserver = new MutationObserver(records => {
                        if (records.some(record => (record.target as Element).closest?.('#submitResultContainer')
                            || [...record.addedNodes, ...record.removedNodes].some(node => (node as Element).id === 'submitResultContainer'))) resultChanged = true;
                    });
                    resultObserver.observe(result.parentElement, { childList: true, subtree: true, characterData: true });
                }
            }
            const submissionUrl = window.location.href;
            automation.state = 'SUBMITTING'; updateAutomationUI();
            submit.click();
            automation.state = 'WAITING_FOR_RESULT'; updateAutomationUI();
            const deadline = Date.now() + 60000;
            let sawPending = !previousResult;
            while (Date.now() < deadline) {
                if (!(await waitWhilePaused(runId))) return;
                if (window.location.href !== submissionUrl) throw new Error('Page changed while waiting for the coding result.');
                const afterSubmit = getAuthorizedQuestion();
                // Submissions replaces Description on this portal. Result detection
                // must continue even when the original prompt is no longer mounted.
                if (afterSubmit && afterSubmit.signature !== question.signature) throw new Error('Question changed while waiting for the coding result.');
                const status = window.BrowserAssistantCoding.getResult(document);
                if (!status) sawPending = true;
                if (sawPending || resultChanged || status !== previousResult) {
                    if (status === 'failed') {
                        if (repairAttempt >= 2) throw new Error('Tests still fail after two automatic repairs. Review the latest judge feedback.');
                        const feedback = window.BrowserAssistantCoding.getFailureFeedback(document);
                        if (!feedback) throw new Error('Tests failed, but readable judge feedback was not available.');
                        automation.state = 'REPAIRING_CODE'; updateAutomationUI();
                        const description = window.BrowserAssistantCoding.getDescriptionTab(document);
                        description?.click();
                        const repairDeadline = Date.now() + 15000;
                        while (Date.now() < repairDeadline) {
                            if (!(await waitWhilePaused(runId))) return;
                            if (window.location.href !== submissionUrl) throw new Error('Page changed before repair.');
                            const restored = getAuthorizedQuestion();
                            if (restored?.signature === question.signature) {
                                return await runCodingAutomation(restored, runId, repairAttempt + 1, feedback, starter);
                            }
                            await new Promise(resolve => setTimeout(resolve, 250));
                        }
                        throw new Error('Could not reopen the original description for code repair.');
                    }
                    if (status === 'passed') { automation.completed += 1; if (!automation.batch) stopAutomation('COMPLETED'); return true; }
                }
                await new Promise(resolve => setTimeout(resolve, 250));
            }
            throw new Error('Code submitted; success was not confirmed. Check the judge result.');
        } catch (error) {
            if (!active()) return;
            automation.error = error.message;
            stopAutomation('PAUSED');
        } finally {
            resultObserver?.disconnect();
        }
    }

    const CODING_BATCH_KEY = 'browserAssistantCodingBatch';

    function codingQuestionPath(value, baseUrl) {
        if (!value) return '';
        try { return new URL(value, baseUrl).pathname.replace(/\/$/, ''); }
        catch { return ''; }
    }

    function rememberCompletedCodingQuestion(batch, fallbackUrl = '') {
        batch.done ||= [];
        batch.doneUrls ||= [];
        if (batch.title && !batch.done.includes(batch.title)) batch.done.push(batch.title);
        const baseUrl = batch.listUrl || fallbackUrl || location.href;
        const path = codingQuestionPath(batch.questionUrl || fallbackUrl, baseUrl);
        if (path && !batch.doneUrls.includes(path)) batch.doneUrls.push(path);
    }

    function wasCompletedCodingQuestion(batch, row) {
        const norm = value => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const rowTitle = norm(row.title);
        const titleSeen = Boolean(rowTitle && (batch.done || []).some(item => norm(item) === rowTitle));
        const rowPath = codingQuestionPath(row.href, batch.listUrl || location.href);
        const urlSeen = Boolean(rowPath && (batch.doneUrls || []).includes(rowPath));
        return titleSeen || urlSeen;
    }

    async function startCodingBatch(saved = null) {
        const context = getAutomationContext();
        if (context.mode !== 'FULL' || !automationPolicy.canExecute('navigate', context)) return;
        const kind = saved?.kind || (window.BrowserAssistantCodingBatch.isCoursePracticeList?.(document) ? 'course-practice' : 'problems-set');
        const batch = saved || { origin: location.origin, kind, listUrl: location.href, phase: 'list', done: [], doneUrls: [], completed: 0 };
        batch.kind ||= 'problems-set';
        batch.done ||= [];
        batch.doneUrls ||= [];
        if (batch.origin !== location.origin) return;
        automation.runId += 1;
        const runId = automation.runId;
        automation.running = true; automation.paused = false; automation.error = '';
        automation.targetId = context.target.id; automation.batch = batch;
        automation.completed = batch.completed;
        if (!directRun) {
            isHidden = false; isCollapsed = false; root.style.display = 'block'; selectedTab = 'qa'; render();
        }
        const persist = phase => {
            batch.phase = phase; batch.updatedAt = Date.now();
            sessionStorage.setItem(CODING_BATCH_KEY, JSON.stringify(batch));
        };
        const waitFor = async (predicate, timeout = 20000) => {
            const deadline = Date.now() + timeout;
            while (Date.now() < deadline) {
                if (!(await waitWhilePaused(runId))) return null;
                const value = predicate();
                if (value) return value;
                // CCBP navigates client-side; short polling keeps the batch
                // moving as soon as its list or next question is rendered.
                await new Promise(resolve => setTimeout(resolve, 125));
            }
            return null;
        };
        const isListReady = () => {
            const codingBatch = window.BrowserAssistantCodingBatch;
            if (batch.listUrl && location.pathname.replace(/\/$/, '') !== new URL(batch.listUrl).pathname.replace(/\/$/, '')) return false;
            return batch.kind === 'course-practice'
                ? Boolean(codingBatch.isCoursePracticeList?.(document))
                : Boolean(codingBatch.pageRange(document));
        };
        const visited = new Set();
        let filterChanges = 0;
        try {
            if (batch.phase === 'busy') throw new Error('Page reloaded during solving/submission. Check the judge result, then restart from the problem list.');
            while (await waitWhilePaused(runId)) {
                if (location.origin !== batch.origin || getAutomationContext().mode !== 'FULL') throw new Error('Batch left its starting website.');
                if (batch.phase === 'question' || batch.phase === 'return') {
                    if (batch.phase === 'question') {
                    automation.state = 'LOADING_QUESTION'; updateAutomationUI();
                    let descriptionOpened = false;
                    let onlineIdeQuestion: AssistantOnlineIdeQuestion | null = null;
                    const question = await waitFor(() => {
                        const ideFound = window.BrowserAssistantCoding?.getOnlineIdeQuestion?.(document, location);
                        if (ideFound) {
                            const titleMatch = !batch.title || normalizeAutomationText(ideFound.title).toLowerCase() === normalizeAutomationText(batch.title).toLowerCase()
                                || normalizeAutomationText(ideFound.text).toLowerCase().includes(batch.title.toLowerCase());
                            if (titleMatch) {
                                onlineIdeQuestion = ideFound;
                                return ideFound;
                            }
                        }
                        const found = getAuthorizedQuestion();
                        if (!found) {
                            if (!descriptionOpened) {
                                const descTab = window.BrowserAssistantCoding?.getDescriptionTab?.(document);
                                if (descTab) { descriptionOpened = true; descTab.click(); }
                            }
                            return null;
                        }
                        const matches = window.BrowserAssistantCodingBatch.matchesQuestion?.(found, batch, location.href)
                            ?? (found?.type === 'code' && normalizeAutomationText(found.text).toLowerCase().includes(batch.title.toLowerCase()));
                        return matches ? found : null;
                    });
                    if (!automation.running || automation.runId !== runId) return;
                    if (!question) throw new Error(window.BrowserAssistantCoding.getDetectionError() || 'Selected coding question did not load or its title did not match.');
                    persist('busy');
                    const passed = onlineIdeQuestion
                        ? await runOnlineIdeAutomation(onlineIdeQuestion, {batchMode: true})
                        : await runCodingAutomation(question, runId);
                    if (!passed || !automation.running || automation.runId !== runId) return;
                    if (onlineIdeQuestion) await safeSendMessage({action:'focusQuestionTab'}).catch(() => {});
                    // Keep both title and URL. CCBP may leave a newly accepted
                    // item marked "In Progress" briefly after returning to the
                    // list, so status alone is not enough to prevent a retry.
                    batch.title ||= question.title || '';
                    batch.questionUrl ||= location.href;
                    rememberCompletedCodingQuestion(batch, location.href); batch.completed = automation.completed;
                    }
                    const nextBtn = batch.kind === 'course-practice' && !batch.listUrl
                        ? window.BrowserAssistantCoding?.getNext?.(document) : null;
                    if (nextBtn) {
                        const prevUrl = location.href;
                        automation.state = 'OPENING_NEXT_QUESTION'; automation.pendingNavigation = true; updateAutomationUI();
                        nextBtn.click();
                        let saveConfirmed = false;
                        const moved = await waitFor(() => {
                            if (isListReady()) return 'list';
                            const yes = window.BrowserAssistantCodingBatch.getSaveBeforeLeaving?.(document);
                            if (yes && !saveConfirmed) {
                                saveConfirmed = true;
                                automation.state = 'SAVING_BEFORE_LEAVING'; updateAutomationUI();
                                yes.click();
                            }
                            if (location.href !== prevUrl) return 'next';
                            if (window.BrowserAssistantCoding?.getResult?.(document) !== 'passed'
                                && (getAuthorizedQuestion() || window.BrowserAssistantCoding?.getDescriptionTab?.(document))) return 'next';
                            return false;
                        });
                        if (!automation.running || automation.runId !== runId) return;
                        if (moved === 'list') {
                            batch.listUrl ||= location.href;
                            visited.clear(); batch.title = ''; batch.questionUrl = null; persist('list');
                            continue;
                        }
                        if (moved === 'next') {
                            batch.title = ''; batch.questionUrl = null; persist('question');
                            continue;
                        }
                    }
                    persist('list');
                    automation.state = 'RETURNING_TO_LIST'; automation.pendingNavigation = true; updateAutomationUI();
                    const back = window.BrowserAssistantCodingBatch.getBackControl(document, batch.listUrl);
                    if (!back) throw new Error('Accepted. Question Bank Back button was not found; return to the list to continue.');
                    const leftFromUrl = location.href;
                    back.click();
                    let saveConfirmed = false;
                    const returned = await waitFor(() => {
                        if (isListReady()) return true;
                        const yes = window.BrowserAssistantCodingBatch.getSaveBeforeLeaving?.(document);
                        if (yes && !saveConfirmed) {
                            saveConfirmed = true;
                            automation.state = 'SAVING_BEFORE_LEAVING'; updateAutomationUI();
                            yes.click();
                        }
                        return false;
                    });
                    if (!automation.running || automation.runId !== runId) return;
                    if (!returned) {
                        if (!batch.listUrl && location.href !== leftFromUrl && !getAuthorizedQuestion()) {
                            stopAutomation('COMPLETED');
                            return;
                        }
                        throw new Error('Accepted. Back was clicked, but the problem list did not load.');
                    }
                    batch.listUrl ||= location.href;
                    visited.clear(); batch.title = ''; batch.questionUrl = null; persist('list');
                    continue;
                }
                automation.state = 'FINDING_UNSOLVED'; updateAutomationUI();
                const listReady = await waitFor(isListReady);
                if (!automation.running || automation.runId !== runId) return;
                if (!listReady) throw new Error('Problem list or pagination count did not load.');
                const filterStep = batch.kind === 'course-practice' ? null : window.BrowserAssistantCodingBatch.courseFilterStep?.(document);
                if (filterStep?.error) throw new Error(filterStep.error);
                if (filterStep?.control) {
                    if (++filterChanges > 20) throw new Error('Course filters are not updating. Check the filter selection and restart.');
                    automation.state = 'FILTERING_COURSES'; updateAutomationUI();
                    filterStep.control.click();
                    await new Promise(resolve => setTimeout(resolve, 750));
                    continue;
                }
                const rows = window.BrowserAssistantCodingBatch.rows(document);
                const next = rows.find(row => !wasCompletedCodingQuestion(batch, row));
                if (next) {
                    batch.title = next.title; batch.questionUrl = next.href || null; persist('question');
                    automation.state = 'OPENING_QUESTION'; automation.pendingNavigation = true; updateAutomationUI();
                    next.action.click();
                    continue;
                }
                if (batch.kind === 'course-practice') {
                    stopAutomation('COMPLETED');
                    return;
                }
                const key = window.BrowserAssistantCodingBatch.pageKey(document);
                if (visited.has(key)) throw new Error('Pagination repeated the same problem list.');
                visited.add(key);
                const range = window.BrowserAssistantCodingBatch.pageRange(document);
                const nextPage = window.BrowserAssistantCodingBatch.nextPage(document);
                if (!nextPage) {
                    if (range && range.end >= range.total) { stopAutomation('COMPLETED'); return; }
                    throw new Error('No Not Attempted or In Progress questions on this page; the next-page control could not be identified.');
                }
                persist('list');
                automation.state = 'NEXT_LIST_PAGE'; automation.pendingNavigation = true; updateAutomationUI();
                nextPage.click();
                const changed = await waitFor(() => {
                    const updated = window.BrowserAssistantCodingBatch.pageRange(document);
                    return updated && updated.start !== range.start;
                });
                if (!automation.running || automation.runId !== runId) return;
                if (!changed) throw new Error('Next problem-list page did not load.');
            }
        } catch (error) {
            if (automation.runId !== runId) return;
            automation.error = error.message; stopAutomation('PAUSED');
        }
    }

    async function resumeCodingBatch() {
        let saved;
        try { saved = JSON.parse(sessionStorage.getItem(CODING_BATCH_KEY) || 'null'); } catch { return false; }
        if (!saved) return false;
        if (saved.origin !== location.origin || Date.now() - saved.updatedAt > 120000) {
            sessionStorage.removeItem(CODING_BATCH_KEY); return false;
        }
        await startCodingBatch(saved);
        return true;
    }

    async function runOnlineIdeAutomation(question: AssistantOnlineIdeQuestion, options: {batchMode?: boolean} = {}) {
        const batchMode = Boolean(options.batchMode);
        if (question.solved) {
            if (!batchMode) stopAutomation('ALREADY_SOLVED');
            return true;
        }
        const url = location.href;
        if (!batchMode) automation.runId += 1;
        const runId = automation.runId;
        automation.running = true;
        automation.paused = false;
        if (!batchMode) automation.completed = 0;
        automation.error = '';
        automation.codingQuestionText = question.title;
        automation.state = 'PREPARING_APP_JS';
        updateAutomationUI();
        const current = () => location.href === url && automation.runId === runId;
        async function openOnlineIde() {
            let ide = await safeSendMessage({action:'focusOnlineIde'});
            if (!(await waitWhilePaused(runId)) || !current()) return;
            if (!ide?.found) {
                const fresh = window.BrowserAssistantCoding.getOnlineIdeQuestion(document, location);
                if (!fresh || fresh.text !== question.text) throw new Error('The IDE question changed before opening.');
                fresh.button.click();
                const deadline = Date.now() + 10000;
                do {
                    if (!(await waitWhilePaused(runId)) || !current()) return;
                    ide = await safeSendMessage({action:'focusOnlineIde'});
                    if (ide?.found || Date.now() >= deadline) break;
                    await new Promise(resolve => setTimeout(resolve, 500));
                } while (!ide?.found && Date.now() < deadline);
            }
            return ide;
        }
        try {
            let feedback = '';
            let lastEntryFile = 'app.js';
            let response;
            let solution;
            for (let repairAttempt = 0; repairAttempt <= 2; repairAttempt++) {
                const idePrompt = `${question.text}\n\nGenerate the complete single-file entry solution (${lastEntryFile}, server.js, or index.js) for the online Node.js IDE. Put all required schemas, models, routes, middleware, and server/export code in one self-contained file without importing nonexistent local helper files. Use the stated database/ODM (SQLite, PostgreSQL, Mongoose, or MongoDB), schema, route methods, response bodies, and exports. Initialize database/Mongoose connections unconditionally at module load (do NOT guard mongoose.connect inside if (require.main === module) — automated tests import the module and time out if it does not connect); only guard app.listen(...) when appropriate. Follow the exact exports requested (if tests may destructure { app, Model } or default-import app, ensure the requested export format is satisfied). Return complete runnable source code.`
                    + (feedback ? `\nCurrent code:\n${solution?.code || ''}\nThe previous IDE test submission failed. Fix EVERY failing test case using the judge feedback below and return the complete corrected code:\n${feedback}` : '');
                const solveCall = () => apiRequest('/solve', 'POST', {
                    url, practice_type:'code', language:'javascript', review_before_submit:true,
                    repair_attempt: repairAttempt,
                    text: idePrompt,
                });
                const [ide, nextResponse] = repairAttempt === 0
                    ? await Promise.all([openOnlineIde(), solveCall()])
                    : [{found: true}, await solveCall()];
                response = nextResponse;
                if (!(await waitWhilePaused(runId)) || !current()) return false;
                if (!response?.ok) throw window.BrowserAssistantAnswerRequests.failure(response);
                const solutions = JSON.parse(response.data.results);
                if (!Array.isArray(solutions) || solutions.length !== 1 || solutions[0].type !== 'code'
                    || typeof solutions[0].code !== 'string' || !solutions[0].code.trim()) {
                    throw new Error('The server did not return a complete app.js solution.');
                }
                solution = solutions[0];
                let instructions = ide?.found
                    ? 'Copy into app.js in the IDE tab after the workspace is ready, then save.'
                    : 'Use the portal Open IDE button, then copy into app.js and save.';
                const context = getAutomationContext();
                if (ide?.found && question.workspace && response.data.code_reviewed === true
                    && automationPolicy.canExecute('fill',context) && automationPolicy.canExecute('submit',context)) {
                    const token = crypto.randomUUID();
                    const target = {workspace:question.workspace,token};
                    automation.state = 'WAITING_FOR_IDE';
                    updateAutomationUI();
                    const deadline = Date.now() + 240000;
                    let launched;
                    do {
                        if (!(await waitWhilePaused(runId)) || !current()) return false;
                        launched = await safeSendMessage({action:'runOnlineIde',...target,code:solution.code,replace:true});
                        if (!launched?.retry) break;
                        if (launched.error) {
                            automation.error = launched.error;
                            updateAutomationUI();
                        }
                        await new Promise(resolve=>setTimeout(resolve,1000));
                    } while (Date.now() < deadline);
                    if (!current()) return false;
                    if (launched?.entryFile) lastEntryFile = launched.entryFile;
                    if (launched?.alreadyPassed) {
                        automation.completed += 1;
                        if (batchMode) return true;
                        const canAdvance = typeof document !== 'undefined' && automationPolicy.canExecute('navigate', getAutomationContext())
                            && (window.BrowserAssistantCoding?.getNext?.(document) || window.BrowserAssistantCodingBatch?.getPracticeHeaderBack?.(document));
                        if (canAdvance) {
                            await safeSendMessage({action:'focusQuestionTab'}).catch(() => {});
                            const path = codingQuestionPath(location.href, location.href);
                            await startCodingBatch({origin: location.origin, kind: 'course-practice', listUrl: '', phase: 'return', title: question.title || '', questionUrl: location.href, done: [], doneUrls: path ? [path] : [], completed: automation.completed});
                            return true;
                        }
                        stopAutomation('ALREADY_SOLVED');
                        return true;
                    }
                    if (launched?.started) {
                        automation.state = 'WAITING_FOR_IDE_GRADING';
                        automation.error = launched.entryFile
                            ? `Submitted via ${launched.entryFile}; waiting for grading results in the IDE terminal.`
                            : 'Submitted to the IDE terminal; waiting for grading results.';
                        updateAutomationUI();
                        const resultDeadline = Date.now() + 240000;
                        let result;
                        while (current() && Date.now() < resultDeadline) {
                            if (!(await waitWhilePaused(runId)) || !current()) return false;
                            result = await safeSendMessage({action:'onlineIdeStatus',...target});
                            if (!current()) return false;
                            if (result?.done) break;
                            if (result?.ok === false && !result.retry) break;
                            await new Promise(resolve=>setTimeout(resolve,1000));
                        }
                        if (!current()) return false;
                        if (result?.done) {
                            if (result.passed) {
                                automation.completed += 1;
                                automation.error = '';
                                if (batchMode) return true;
                                const canAdvance = typeof document !== 'undefined' && automationPolicy.canExecute('navigate', getAutomationContext())
                                    && (window.BrowserAssistantCoding?.getNext?.(document) || window.BrowserAssistantCodingBatch?.getPracticeHeaderBack?.(document));
                                if (canAdvance) {
                                    await safeSendMessage({action:'focusQuestionTab'}).catch(() => {});
                                    const path = codingQuestionPath(location.href, location.href);
                                    await startCodingBatch({origin: location.origin, kind: 'course-practice', listUrl: '', phase: 'return', title: question.title || '', questionUrl: location.href, done: [], doneUrls: path ? [path] : [], completed: automation.completed});
                                    return true;
                                }
                                stopAutomation('COMPLETED');
                                return true;
                            }
                            if (repairAttempt < 2) {
                                feedback = result.feedback || (result.saveUnconfirmed
                                    ? `Save confirmation failed for ${lastEntryFile}. Ensure complete code is saved cleanly.`
                                    : 'The IDE submission did not pass all test cases. Re-check every route, schema rule, status code, error message, and export.');
                                if (result.currentCode) solution = {...solution, code: result.currentCode};
                                automation.state = 'REPAIRING_CODE';
                                automation.error = `Tests did not pass yet; repairing solution (attempt ${repairAttempt + 1}/2)…`;
                                updateAutomationUI();
                                continue;
                            }
                            if (result.saveUnconfirmed) automation.error = `Code was pasted into ${lastEntryFile}, but the saved file did not match. Check ${lastEntryFile} and save before running it.`;
                            else automation.error = result.submitted
                                ? `Tests still failed after two automatic repairs. Check the IDE terminal results.${result.feedback ? ' (' + result.feedback.slice(-180) + ')' : ''}`
                                : `The IDE command finished without a confirmed submission.${result.feedback ? ' Terminal: ' + result.feedback.slice(-180) : ' Check the terminal.'}`;
                            stopAutomation('CHECK_IDE_RESULT');
                            displayResults([{...solution, title:lastEntryFile, approach:[automation.error, solution.approach].filter(Boolean).join(' ')}], response.data.provider);
                            return false;
                        }
                        automation.error = 'The command was sent. Check its result in the IDE terminal.';
                        stopAutomation('CHECK_IDE_RESULT');
                        return false;
                    }
                    if (launched?.error) {
                        automation.error = launched.error;
                        instructions = `${launched.error} ${instructions}`;
                    }
                }
                if (!batchMode) {
                    stopAutomation('CODE_READY');
                    displayResults([{...solution, title:lastEntryFile, approach:[instructions, solution.approach].filter(Boolean).join(' ')}], response.data.provider);
                }
                return false;
            }
            return false;
        } catch (error) {
            if (current()) { automation.error = error.message; stopAutomation('ERROR'); }
            return false;
        } finally {
            if (!batchMode && automation.runId === runId) stopAutomation('STOPPED');
        }
    }

    async function continueAfterUnverifiedQuestion(question, runId, reason, allowSkip = true) {
        if (!(await waitWhilePaused(runId))) return false;
        const initial = getAutomationContext();
        const adapter = getAutomationAdapter(initial);
        if (!adapter || initial.target.id !== automation.targetId) {
            stopAutomation('UNAUTHORIZED');
            return false;
        }
        const fresh = getAuthorizedQuestion(initial);
        const sameQuestion = fresh?.signature === question.signature && hasSameQuestionOptions(question, fresh);
        const practice = initial.target.id === 'ccbp-learning-practice'
            && /^\/(?:default-question|primitive-coding(?:-review)?)\/practice\//.test(location.pathname);
        const hasDraft = fresh?.input?.value?.trim() || fresh?.options.some(option => option.isSelected?.() || option.input?.checked);
        if (allowSkip && practice && sameQuestion && !hasDraft && question.type !== 'ordering'
            && !adapter.isSaving?.(document) && !adapter.getSubmittedAdvance?.(document)
            && automationPolicy.canExecute('click', initial) && automationPolicy.canExecute('validate', initial)) {
            const skip = adapter.getPracticeSkip?.(document, fresh);
            if (skip) {
                automation.state = 'DEFERRING_QUESTION';
                automation.error = reason;
                automation.pendingNavigation = true;
                updateAutomationUI();
                skip.click();
                const transition = await waitForPracticeTransition(question.signature, runId);
                if (!automation.running || automation.runId !== runId) return false;
                automation.pendingNavigation = false;
                if (transition === 'next' || transition === 'complete') {
                    automation.deferredQuestions.add(question.signature);
                    automation.error = '';
                    return true;
                }
            }
        }

        automation.state = 'WAITING_FOR_REVIEW';
        automation.error = `${reason} Use the page controls to review and move to the next question. Automation will continue here.`;
        updateAutomationUI();
        while (await waitWhilePaused(runId)) {
            if (automation.state !== 'WAITING_FOR_REVIEW') {
                automation.state = 'WAITING_FOR_REVIEW';
                updateAutomationUI();
            }
            const context = getAutomationContext();
            const currentAdapter = getAutomationAdapter(context);
            if (context.mode !== 'FULL' || context.target.id !== initial.target.id || currentAdapter?.id !== adapter.id) {
                stopAutomation('UNAUTHORIZED');
                return false;
            }
            const blocked = currentAdapter.getBlockingReason?.(document);
            if (blocked) {
                automation.error = blocked;
                stopAutomation('PAUSED');
                return false;
            }
            if (!currentAdapter.isSaving?.(document)) {
                const current = getAuthorizedQuestion(context);
                if (currentAdapter.getSubmittedAdvance?.(document) || currentAdapter.isComplete(document)
                    || (current && current.signature !== question.signature && !hasSameQuestionOptions(question, current))) {
                    automation.error = '';
                    return true;
                }
            }
            await new Promise(resolve => setTimeout(resolve, 250));
        }
        return false;
    }

    async function solveCompoundQuestion(compound, runId, adapter) {
        const url = location.href;
        const freeResponse = compound.type === 'compound-short-answer';
        const findCurrent = (position) => {
            const context = getAutomationContext();
            if (location.href !== url || context.target.id !== automation.targetId
                || !automationPolicy.canExecute(freeResponse ? 'fill' : 'select', context)
                || !automationPolicy.canExecute('validate', context)) return null;
            const fresh = getAuthorizedQuestion(context);
            if (fresh?.signature !== compound.signature) return null;
            const group = fresh.compoundQuestions[position];
            if (!group || group.input?.disabled || group.input?.readOnly
                || group.options.some(option => option.disabled)) return null;
            return group;
        };
        const answers: (string | number)[] = [];
        for (let position = 0; position < compound.compoundQuestions.length; position++) {
            if (!(await waitWhilePaused(runId))) return null;
            const question = findCurrent(position);
            if (!question) throw new Error('A linked question changed or is already locked. Review it on the page.');
            automation.state = 'SOLVING'; updateAutomationUI();
            const keyword = question.requiredWord;
            const format = freeResponse ? (keyword ? `Question format: 2 to 5 words including the given word ${keyword}.` : 'Question format: one word.')
                : `Question format: select one answer.\n${question.options.map((option, index) => `${String.fromCharCode(65 + index)}. ${option.text}`).join('\n')}`;
            const prompt = `Reading context:\n${compound.compoundContext || ''}\n\nAnswer only this question: ${question.text}\n${format}`;
            const response = await window.BrowserAssistantAnswerRequests.run({
                request: () => apiRequest('/solve', 'POST', {
                    text: prompt, url, practice_type: 'mcq', verify_answer: true, require_answer_agreement: true,
                }),
                active: () => automation.running && automation.runId === runId,
                ready: () => waitWhilePaused(runId),
                current: () => Boolean(findCurrent(position)),
                onRetry: ({attempt, attempts, message}) => {
                    automation.state = 'RETRYING_REQUEST';
                    automation.error = `Temporary answer service issue. Retrying ${attempt}/${attempts}: ${message}`;
                    updateAutomationUI();
                },
                sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
            });
            if (!response) return null;
            if (response.data?.answer_agreement !== true) throw new Error('Update and restart the Browser Assistant backend to verify linked answers.');
            let results;
            try { results = JSON.parse(response.data.results); } catch { throw new Error('The answer service returned invalid linked-question data.'); }
            if (!Array.isArray(results) || results.length !== 1 || results[0]?.type !== 'mcq') {
                throw new Error('Expected one verified answer for each linked question.');
            }
            if (freeResponse) {
                const value = results[0].answer;
                const words = typeof value === 'string' ? value.trim().split(/\s+/) : [];
                if (!words.every(word => /^\p{L}+(?:['’\-]\p{L}+)*$/u.test(word))
                    || (keyword ? words.length < 2 || words.length > 5 || !words.some(word => word.toLowerCase() === keyword.toLowerCase())
                        : words.length !== 1)) {
                    throw new Error(`Blank ${position + 1} requires ${keyword ? `two to five words including ${keyword}` : 'one word'}. Review the answer before submitting.`);
                }
                answers.push(words.join(' '));
            } else {
                const indexes = answerIndexesFromResult(results, question);
                if (indexes.length !== 1) throw new Error('The verified answer did not match this linked question’s displayed options.');
                answers.push(indexes[0]);
            }
        }
        automation.error = ''; automation.state = freeResponse ? 'FILLING' : 'SELECTING'; updateAutomationUI();
        for (const [position, answer] of answers.entries()) {
            if (!(await waitWhilePaused(runId))) return null;
            const question = findCurrent(position);
            if (!question) throw new Error('A linked answer field or option disappeared.');
            if (freeResponse) {
                if (question.input.value !== answer) fillPracticeField(question.input, answer);
            } else {
                const option = question.options[answer];
                if (!(option.isSelected?.() || option.input?.checked)) (option.input || option.control)?.click();
            }
            let selected = false;
            for (let attempt = 0; attempt < 50; attempt++) {
                if (!(await waitWhilePaused(runId))) return null;
                const current = findCurrent(position);
                if (current && linkedAnswerMatches(current, answer)) { selected = true; break; }
                await new Promise(resolve => setTimeout(resolve, 50));
            }
            if (!selected) throw new Error(`The answer could not be entered for linked question ${position + 1}. Review the group before submitting.`);
        }
        return waitForQuestionSubmit(compound, runId, adapter, null, '', answers);
    }

    async function submitPracticeAnswer(question, button, runId, adapter) {
        if (automation.oneShot) {
            const oneShotRun = automation.runId;
            automation.state = 'SUBMITTING'; updateAutomationUI();
            automation.processed.add(question.signature);
            button.click();
            automation.state = 'WAITING_FOR_SUBMIT_CONFIRMATION'; updateAutomationUI();
            const transition = await waitForAdvanceOrTransition(question.signature, runId, adapter);
            if (!automation.running || automation.runId !== oneShotRun) return false;
            // The one-question run confirms the submission but never advances:
            // no Next, no Continue, no Proceed, and no further questions.
            const confirmed = transition === 'next' || transition === 'complete'
                || Boolean(transition && (transition.advance || transition.proceed));
            if (confirmed) {
                automation.completed = 1;
                stopAutomation('COMPLETED');
            } else {
                const blockedReason = transition && typeof transition === 'object' ? transition.blocked : null;
                automation.error = blockedReason
                    || 'Submit was clicked, but the portal did not confirm the submission within 15 seconds. Check this question on the page.';
                stopAutomation('PAUSED');
            }
            return false;
        }
        automation.state = 'SUBMITTING'; updateAutomationUI();
        automation.processed.add(question.signature);
        button.click();
        automation.state = 'WAITING_FOR_NEXT'; updateAutomationUI();
        let transition = await waitForAdvanceOrTransition(question.signature, runId, adapter);
        if (!automation.running || automation.runId !== runId) return false;
        if ((transition as { proceed?: HTMLElement })?.proceed) {
            automation.state = 'OPENING_COURSE';
            automation.pendingNavigation = true;
            updateAutomationUI();
            saveCourseResume('course', (transition as { context: AssistantContext }).context, {
                currentTitle: adapter.getCurrentPracticeTitle?.(document) || '',
            });
            (transition as { proceed: HTMLElement }).proceed.click();
            return false;
        }
        if ((transition as { advance?: HTMLElement })?.advance) {
            if (!automationPolicy.canExecute('click', (transition as { context: AssistantContext }).context)) {
                automation.error = 'Target policy does not permit Next.'; stopAutomation('UNAUTHORIZED'); return false;
            }
            (transition as { advance: HTMLElement }).advance.click();
            transition = await waitForPracticeTransition(question.signature, runId);
            if (!automation.running || automation.runId !== runId) return false;
        }
        if (transition === 'next' || transition === 'complete') automation.completed += 1;
        if (transition === 'complete') {
            stopAutomation(automation.deferredQuestions.size ? 'REVIEW_NEEDED' : 'COMPLETED');
        } else if (transition !== 'next') {
            automation.error = (transition as { blocked?: string })?.blocked || 'Next question did not appear in time.';
            stopAutomation('PAUSED');
        }
        return transition === 'next';
    }

    async function startPracticeAutomation(options: {oneShot?: boolean; selectOnly?: boolean} = {}) {
        const oneShot = Boolean(options.oneShot);
        if (window.BrowserAssistantJournal?.matches()) {
            await window.BrowserAssistantJournal.start(); updateAutomationUI(); return;
        }
        if (window.location.origin === 'https://learning.ccbp.in' && window.location.pathname === '/') {
            automation.state = 'OPEN_PRACTICE';
            automation.error = 'Open a practice or quiz question first. Mentor feedback on the Home page is not a quiz.';
            updateAutomationUI();
            return;
        }
        // A question opened by the user uses the one-question solver below.
        // Only an explicit Start on the problem list begins a filtered batch.
        // Do not enter the batch's return phase before solving this question.
        if (window.location.pathname.replace(/\/$/, '') === '/problems-set'
            || (!oneShot && window.location.origin === 'https://learning.ccbp.in'
                && window.BrowserAssistantCodingBatch?.isCoursePracticeList?.(document))) {
            await startCodingBatch(); return;
        }
        const initialContext = getAutomationContext();
        const adapter = getAutomationAdapter(initialContext);
        if (initialContext.mode !== 'FULL' || !adapter) {
            automation.state = 'UNAUTHORIZED';
            automation.error = 'This origin or page is not authorized.';
            updateAutomationUI();
            return;
        }
        automation.oneShot = oneShot;
        automation.selectOnly = Boolean(options.selectOnly) && oneShot;
        // The one-question shortcut never opens practices, editors, or batch
        // lists: it answers the question already shown on this screen.
        if (oneShot) {
            if (!getAuthorizedQuestion(initialContext)
                || (initialContext.target.id === 'ccbp-learning-practice' && adapter.isWaitingForInstructor?.(document))) {
                automation.error = 'Open the question you want to answer before using Shift+4.';
                stopAutomation('PAUSED');
                return;
            }
        }
        const onlineIde = window.BrowserAssistantCoding?.getOnlineIdeQuestion?.(document, location);
        if (onlineIde && automationPolicy.canExecute('navigate', initialContext)) {
            await runOnlineIdeAutomation(onlineIde);
            return;
        }
        if (!oneShot && automationPolicy.canExecute('navigate', initialContext)
            && (window.BrowserAssistantCodingBatch?.getPracticeHeaderBack?.(document) || window.BrowserAssistantCoding?.getNext?.(document))) {
            const codingQuestion = getAuthorizedQuestion(initialContext);
            if (codingQuestion?.type === 'code') {
                await startCodingBatch({
                    origin: location.origin, kind: 'course-practice', listUrl: '', phase: 'question',
                    title: codingQuestion.title || '', questionUrl: location.href, done: [], doneUrls: [], completed: 0,
                });
                return;
            }
            if (!codingQuestion && window.BrowserAssistantCoding?.getResult?.(document) === 'passed') {
                const currentPath = codingQuestionPath(location.href, location.href);
                await startCodingBatch({
                    origin: location.origin, kind: 'course-practice', listUrl: '', phase: 'return',
                    title: '', questionUrl: location.href, done: [], doneUrls: currentPath ? [currentPath] : [], completed: 0,
                });
                return;
            }
            if (!codingQuestion && window.BrowserAssistantCoding?.getDescriptionTab?.(document)) {
                await startCodingBatch({
                    origin: location.origin, kind: 'course-practice', listUrl: '', phase: 'question',
                    title: '', questionUrl: location.href, done: [], doneUrls: [], completed: 0,
                });
                return;
            }
        }
        // Course instruction pages have no options yet. Start the selected
        // practice first, then resume when its first question is available.
        const waitingForInstructor = initialContext.target.id === 'ccbp-learning-practice'
            && adapter.isWaitingForInstructor?.(document);
        if (!waitingForInstructor && !getAuthorizedQuestion(initialContext)) {
            const startPractice = adapter.getStartPractice?.(document);
            if (startPractice && automationPolicy.canExecute('navigate', initialContext)) {
                automation.state = 'STARTING_PRACTICE';
                automation.targetId = initialContext.target.id;
                updateAutomationUI();
                saveCourseResume('solve', initialContext);
                startPractice.click();
                setTimeout(() => { void resumeAuthorizedQaAfterNavigation(); }, 900);
                return;
            }
        }
        automation.runId += 1;
        const runId = automation.runId;
        automation.running = true;
        automation.paused = false;
        automation.error = '';
        automation.completed = 0;
        automation.deferredQuestions = new Set();
        automation.targetId = initialContext.target.id;
        automation.pendingNavigation = false;
        automation.currentSignature = null;
        automation.processed.clear();
        updateAutomationUI();

        while (automation.running && automation.runId === runId) {
            if (!(await waitWhilePaused(runId))) break;
            const context = getAutomationContext();
            const currentAdapter = getAutomationAdapter(context);
            if (context.mode !== 'FULL' || currentAdapter?.id !== adapter.id) { stopAutomation('UNAUTHORIZED'); break; }
            if (context.target.id === 'ccbp-learning-practice' && currentAdapter.isWaitingForInstructor?.(document)) {
                if (await waitForReadableQuestion(runId)) continue;
                if (!automation.running || automation.runId !== runId) break;
                automation.error = questionDetectionError();
                stopAutomation('PAUSED'); break;
            }
            const blocked = currentAdapter.getBlockingReason?.(document);
            if (blocked) { automation.error = blocked; stopAutomation('PAUSED'); break; }
            if (currentAdapter.isSaving?.(document)) {
                automation.state = 'WAITING_FOR_SAVE'; updateAutomationUI();
                await new Promise(resolve => setTimeout(resolve, 100));
                continue;
            }
            const finalSubmit = currentAdapter.getFinalQuizSubmit?.(document);
            if (finalSubmit && getAuthorizedQuestion(context)?.compoundSubmit !== finalSubmit) {
                if (automation.oneShot) {
                    automation.error = 'The quiz is complete on this screen; Shift+4 never clicks the final Submit quiz. Review it on the portal.';
                    stopAutomation('PAUSED');
                    break;
                }
                const submitted = await submitCompletedQuiz(finalSubmit, currentAdapter, runId);
                if (!automation.running || automation.runId !== runId) break;
                if (!submitted) automation.error = 'Final Submit was clicked; the portal did not show a submission confirmation. Check its status.';
                stopAutomation(submitted ? 'COMPLETED' : 'PAUSED');
                break;
            }
            if (currentAdapter.isWaitingForParticipants?.(document)) {
                automation.state = 'WAITING_FOR_CLASS'; updateAutomationUI();
                await new Promise(resolve => setTimeout(resolve, 250));
                continue;
            }
            const submittedAdvance = currentAdapter.getSubmittedAdvance?.(document);
            if (submittedAdvance) {
                if (automation.oneShot) {
                    // The visible question is already submitted. The one-question
                    // run must not click its Next control.
                    automation.error = 'This question is already submitted. Shift+4 left its Next control untouched.';
                    stopAutomation('COMPLETED');
                    break;
                }
                if (!automationPolicy.canExecute('click', context)) {
                    automation.error = 'Target policy does not permit Next.'; stopAutomation('UNAUTHORIZED'); break;
                }
                const previousSignature = getAuthorizedQuestion(context)?.signature || automation.currentSignature;
                automation.state = 'OPENING_NEXT_QUESTION'; updateAutomationUI();
                submittedAdvance.click();
                const transition = await waitForPracticeTransition(previousSignature, runId);
                if (!automation.running || automation.runId !== runId) break;
                if (transition === 'next' || transition === 'complete') {
                    automation.completed += 1;
                    automation.deferredQuestions.delete(previousSignature);
                }
                if (transition === 'complete') { stopAutomation(automation.deferredQuestions.size ? 'REVIEW_NEEDED' : 'COMPLETED'); break; }
                if (transition !== 'next') {
                    automation.error = (transition as { blocked?: string })?.blocked || 'Next question did not appear after the submitted answer.'; stopAutomation('PAUSED'); break;
                }
                continue;
            }
            if (currentAdapter.isComplete(document)) {
                if (automation.deferredQuestions.size) {
                    stopAutomation('REVIEW_NEEDED');
                    break;
                }
                const nextPractice = currentAdapter.getNextPractice?.(document);
                if (!nextPractice) { stopAutomation('COMPLETED'); break; }
                if (!automationPolicy.canExecute('navigate', context) && !automationPolicy.canExecute('click', context)) {
                    stopAutomation('COMPLETED');
                    break;
                }
                automation.state = 'OPENING_NEXT_PRACTICE';
                automation.pendingNavigation = true;
                updateAutomationUI();
                const previousUrl = window.location.href;
                try {
                    sessionStorage.setItem(AUTO_RESUME_KEY, JSON.stringify({ targetId: automation.targetId, fromUrl: previousUrl, createdAt: Date.now() }));
                } catch { /* Resuming after a full page navigation is optional. */ }
                nextPractice.click();
                if (!(await waitForNextPracticeQuestion(previousUrl, runId))) {
                    automation.error = 'Next practice did not load in time.';
                    stopAutomation('PAUSED');
                    break;
                }
                continue;
            }
            automation.state = 'DETECTING'; updateAutomationUI();
            let question = getAuthorizedQuestion(context);
            if (!question) question = await waitForReadableQuestion(runId);
            if (!automation.running || automation.runId !== runId) break;
            if (!question) {
                automation.error = questionDetectionError();
                stopAutomation('PAUSED'); break;
            }
            if (question.type === 'code') {
                if (automation.oneShot) {
                    automation.error = 'Shift+4 answers option questions only; coding problems use Alt+A.';
                    stopAutomation('PAUSED');
                    break;
                }
                await runCodingAutomation(question, runId); break;
            }
            automation.codingQuestionText = '';
            if (automation.deferredQuestions.has(question.signature)) {
                automation.currentSignature = question.signature;
                if (automation.oneShot) {
                    automation.error = 'Shift+4 reviews no deferred questions. Use Alt+A on this page.';
                    stopAutomation('PAUSED');
                    break;
                }
                if (await continueAfterUnverifiedQuestion(question, runId, 'This question was deferred earlier.', false)) continue;
                break;
            }
            if (automation.processed.has(question.signature)) { automation.error = 'Repeated question detected.'; stopAutomation('PAUSED'); break; }
            automation.currentSignature = question.signature;
            if (question.compoundQuestions) {
                try {
                    const ready = await solveCompoundQuestion(question, runId, currentAdapter);
                    if (ready?.button && automation.running && automation.runId === runId) {
                        if (automation.oneShot && automation.selectOnly) {
                            // Every visible linked answer is filled; Shift+3
                            // leaves the shared Submit button untouched.
                            stopAfterSelectOnly();
                            break;
                        }
                        if (await submitPracticeAnswer(question, ready.button, runId, currentAdapter)) continue;
                    }
                } catch (error) {
                    if (automation.running && automation.runId === runId) {
                        automation.error = error.message || 'Linked questions could not be completed.';
                        stopAutomation('PAUSED');
                    }
                }
                break;
            }
            automation.state = 'SOLVING'; updateAutomationUI();
            let response;
            try {
                let requestText = question.text;
                if (question.type === 'ordering') {
                    await checkServer();
                    if (!(await waitWhilePaused(runId))) break;
                    const [major, minor, patch] = backendVersion.split('.').map(Number);
                    if (major === 1 || (major === 2 && (minor < 9 || (minor === 9 && patch < 10)))) {
                        throw new Error(`Drag-and-drop needs backend 2.9.10 or newer. Backend ${backendVersion} is running. Restart it, then start automation again.`);
                    }
                }
                if (location.origin === 'https://learning.ccbp.in'
                    && document.querySelector?.('.ace_editor,.monaco-editor,.CodeMirror')) {
                    const snapshot = await readMcqSnippetSnapshot(question, runId);
                    if (!snapshot?.ok) throw new Error(snapshot?.error || 'Full code snippet could not be read.');
                    if (!(await waitWhilePaused(runId))) break;
                    const fresh = getAuthorizedQuestion();
                    if (!hasSameQuestionOptions(question, fresh)) throw new Error('Question changed while reading the code.');
                    // The snapshot fills option code from full models, not the
                    // rows visible when this question was initially detected.
                    question = fresh;
                    automation.currentSignature = question.signature;
                    question.codeSnapshot = JSON.stringify(snapshot.editorSources || snapshot.sources);
                    if (snapshot.sources.length) {
                        const missing = snapshot.sources.filter(source => !question.text.includes(source.trim()));
                        const snippetBlock = (missing.length ? missing : snapshot.sources).join('\n\n');
                        requestText = `${question.text}\nComplete code snippets:\n${snippetBlock}`;
                    }
                }
                const formattedOptions = question.options.map((option, index) => {
                    const own = String.fromCharCode(65 + index);
                    const cleanText = option.text.replace(new RegExp(`^\\s*(?:option\\s+)?${own}\\s*[:.)-]\\s+`, 'i'), '');
                    return `${own}. ${cleanText}`;
                }).join('\n');
                const requestBody = {
                    text: `${requestText}\nQuestion format: ${question.type === 'short-answer' ? 'Free response. Return only the exact value to enter in the JSON answer field, without an option label, explanation, or Markdown.' : question.selectionType === 'multiple' ? 'select all that apply; return every correct option as "Option A: ...; Option B: ...".' : 'select one answer.'}\n${formattedOptions}`,
                    ...(question.type === 'ordering' ? { text: `${requestText}\nReorder ALL items. Return the complete permutation as a JSON array of 1-based item numbers in the answer field (example: [2,1,3]). Check every item appears exactly once.\n${question.options.map((option, index) => `${index + 1}. ${option.text}`).join('\n')}` } : {}),
                    url: window.location.href, practice_type: 'mcq', verify_answer: true,
                };
                const visuals = window.BrowserAssistantQuestionVisuals;
                if (visuals?.nodes(question).length) {
                    automation.state = 'READING_CHART'; updateAutomationUI();
                    await visuals.requireBackend(apiRequest, visuals.nodes(question).length);
                    const snapshot = await visuals.capture(question, safeSendMessage);
                    if (!(await waitWhilePaused(runId))) break;
                    const fresh = getAuthorizedQuestion();
                    if (!hasSameQuestionOptions(question, fresh) || visuals.fingerprint(fresh) !== snapshot.fingerprint) {
                        throw new Error('Question or illustration changed while loading. Please restart.');
                    }
                    question.visualSnapshot = snapshot.fingerprint;
                    automation.state = 'SOLVING'; updateAutomationUI();
                    response = await requestPracticeAnswer(question, runId, '/solve-vision', {
                        image:snapshot.images[0], images:snapshot.images.slice(1),
                        text:requestBody.text, url:requestBody.url, practice_type:'mcq', verify_answer:true,
                    });
                } else {
                    response = await requestPracticeAnswer(question, runId, '/solve', requestBody);
                }
            } catch (error) {
                if (!automation.running || automation.runId !== runId) break;
                automation.error = error.message || 'Local AI server unavailable.';
                if (automation.oneShot) {
                    // The one-question run must not skip or defer anything.
                    if (!['answer_unconfirmed', 'vision_unconfirmed'].includes(error.code)) stopAutomation('ERROR');
                    else stopAutomation('PAUSED');
                    break;
                }
                if (['answer_unconfirmed', 'vision_unconfirmed'].includes(error.code)) {
                    if (await continueAfterUnverifiedQuestion(question, runId, automation.error)) continue;
                } else stopAutomation('ERROR');
                break;
            }
            if (!automation.running || automation.runId !== runId || !response) break;
            automation.error = ''; automation.state = 'SOLVING'; updateAutomationUI();
            if (response.data?.answer_verified !== true) {
                automation.error = 'Answer verification is required. Restart the updated Browser Assistant backend.';
                stopAutomation('PAUSED'); break;
            }
            let results;
            try { results = JSON.parse(response.data.results); } catch { automation.error = 'AI returned an invalid answer.'; stopAutomation('ERROR'); break; }
            if (!Array.isArray(results) || results.length !== 1 || results[0]?.type !== 'mcq') {
                automation.error = 'Expected one verified answer for the current question.';
                stopAutomation('PAUSED'); break;
            }
            if (question.codeSnapshot) {
                let snapshot;
                try { snapshot = await readMcqSnippetSnapshot(question, runId); } catch { snapshot = null; }
                if (!automation.running || automation.runId !== runId) break;
                if (!snapshot?.ok || JSON.stringify(snapshot.editorSources || snapshot.sources) !== question.codeSnapshot) {
                    automation.error = 'The full code snippet changed while solving. Restart on the current question.';
                    stopAutomation('PAUSED'); break;
                }
            }
            const shortAnswer = question.type === 'short-answer';
            const ordering = question.type === 'ordering';
            const rawAnswer = results?.[0]?.answer;
            const answerText = typeof rawAnswer === 'string' || typeof rawAnswer === 'number' ? String(rawAnswer).trim() : '';
            let answerIndexes = shortAnswer ? (answerText ? [0] : []) : answerIndexesFromResult(results, question);
            if (ordering) {
                try {
                    const order = Array.isArray(rawAnswer) ? rawAnswer : JSON.parse(answerText);
                    answerIndexes = Array.isArray(order) && order.length === question.options.length && new Set(order).size === order.length
                        && order.every(value => Number.isInteger(value) && value >= 1 && value <= order.length) ? order.map(value => value - 1) : [];
                } catch { answerIndexes = []; }
            }
            const currentContext = getAutomationContext();
            let current = getAuthorizedQuestion(currentContext);
            if (question.visualSnapshot && (!current || window.BrowserAssistantQuestionVisuals.fingerprint(current) !== question.visualSnapshot)) {
                automation.error = 'Question illustration changed while solving. No answer was selected.';
                stopAutomation('PAUSED'); break;
            }
            // Syntax highlighting can rewrite a visible code block while the
            // AI call is in flight. The ordered option set is the action
            // target, so keep the safety check focused on it rather than on
            // transient code-block markup.
            if (!answerIndexes.length || !current || !hasSameQuestionOptions(question, current)) {
                const reasonText = typeof results[0]?.reasoning === 'string' && results[0].reasoning.trim()
                    ? ` — ${results[0].reasoning.trim().slice(0, 240)}` : '';
                const mismatchMsg = answerText
                    ? `The verified answer did not match the displayed options exactly. Answer: ${answerText}${reasonText}`
                    : 'The verified answer did not match the displayed options exactly.';
                automation.error = !answerIndexes.length ? mismatchMsg : !current ? 'Question controls disappeared while solving.' : 'Question text or options changed while solving. Please retry.';
                if (!automation.oneShot && !answerIndexes.length && current?.signature === question.signature && hasSameQuestionOptions(question, current)) {
                    if (await continueAfterUnverifiedQuestion(question, runId, automation.error)) continue;
                    break;
                }
                stopAutomation('PAUSED'); break;
            }
            if (!automationPolicy.canExecute('select', currentContext) || !automationPolicy.canExecute('validate', currentContext)) { automation.error = 'Target policy does not permit selection or validation.'; stopAutomation('UNAUTHORIZED'); break; }
            if (typeof humanPacePause === 'function' && !(await humanPacePause(runId, 1600))) return false;
        automation.state = 'SELECTING'; updateAutomationUI();
            if (ordering) {
                const active = () => automation.running && automation.runId === runId && getAutomationContext().mode === 'FULL';
                const nativeDrag = (prompt, options, from, to) => safeSendMessage({ action: 'orderingDrag', prompt, options, from, to });
                if (!(await currentAdapter.applyOrder(document, current, answerIndexes, active, nativeDrag))) {
                    automation.error = 'Drag-and-drop order could not be verified. This page may need a different drag adapter.'; stopAutomation('PAUSED'); break;
                }
                const reordered = getAuthorizedQuestion();
                if (!reordered || reordered.text !== question.text || !answerIndexes.every((index, position) => reordered.options[position]?.text === question.options[index].text)) {
                    automation.error = 'Reordered question changed unexpectedly.'; stopAutomation('PAUSED'); break;
                }
                question.signature = reordered.signature;
            }
            if (shortAnswer) {
                if (current.type !== 'short-answer' || !automationPolicy.canExecute('fill', currentContext)) { automation.error = 'Answer field changed or filling is disabled.'; stopAutomation('PAUSED'); break; }
                const field = current.input;
                fillPracticeField(field, answerText);
                if (field.value !== answerText) { automation.error = 'Answer entry could not be verified.'; stopAutomation('PAUSED'); break; }
            }
            if (!shortAnswer && !ordering && current.selectionType === 'multiple') {
                for (const option of current.options) {
                    if (!answerIndexes.includes(option.index) && (option.isSelected?.() || option.input?.checked)) (option.input || option.control)?.click();
                }
            }
            for (const answerIndex of shortAnswer || ordering ? [] : answerIndexes) {
                const option = current.options[answerIndex];
                if (!option || (!option.isSelected?.() && !option.input?.checked)) (option?.input || option?.control)?.click();
                const selected = await waitForOptionSelection(question, answerIndex, runId);
                if (!automation.running || automation.runId !== runId) break;
                if (!selected) { automation.error = 'Selection could not be verified.'; stopAutomation('PAUSED'); break; }
                current = selected;
                if (current.submitted) break;
            }
            if (!automation.running) break;
            if (current.submitted || currentAdapter.getSubmittedAdvance?.(document)) {
                if (automation.oneShot) {
                    // Selecting already submitted this question on the portal.
                    automation.completed = 1;
                    stopAutomation('COMPLETED');
                    break;
                }
                continue;
            }
            if (!shortAnswer && !ordering && current.selectionType === 'multiple' && current.options.some(option => Boolean(option.isSelected?.() || option.input?.checked) !== answerIndexes.includes(option.index))) {
                automation.error = 'Multiple-answer selection could not be verified.'; stopAutomation('PAUSED'); break;
            }
            if (automation.oneShot && automation.selectOnly) {
                // Shift+3 stops here: the verified answer is ticked and stays
                // selected, but no Submit, Next or quiz control is ever clicked.
                stopAfterSelectOnly();
                break;
            }
            let ready;
            try { ready = await waitForQuestionSubmit(question, runId, currentAdapter, answerIndexes, answerText); }
            catch (error) { automation.error = error.message; stopAutomation('PAUSED'); break; }
            if (!ready || !automation.running || automation.runId !== runId) break;
            if (ready.submitted) {
                if (automation.oneShot) {
                    automation.completed = 1;
                    stopAutomation('COMPLETED');
                    break;
                }
                continue;
            }
            if (!(await submitPracticeAnswer(question, ready.button, runId, currentAdapter))) break;
        }
    }

    async function readMcqSnippetSnapshot(question, runId) {
        let lastError = 'Full code snippet could not be read.';
        for (let attempt=0;attempt<3;attempt++) {
            if (!(await waitWhilePaused(runId))) return null;
            if (!hasSameQuestionOptions(question,getAuthorizedQuestion())) throw new Error('Question changed while reading the full code snippet.');
            let snapshot;
            try {snapshot=await safeSendMessage({action:'mcqSnippets'});} catch(error) {lastError=error.message;}
            if (snapshot?.ok && snapshot.sources?.length) {
                if (typeof browserAssistantCacheMcqSnippets === 'function') browserAssistantCacheMcqSnippets(snapshot);
                return snapshot;
            }
            if (snapshot?.ok && !snapshot.sources?.length) lastError='The full snippet editor is still loading; no source was returned.';
            if (snapshot?.error) lastError=snapshot.error;
            // Some pages block MAIN-world injection. The isolated reader can
            // still recover an Ace snippet if its DOM proves every row exists.
            if (typeof browserAssistantReadMcqSnippets === 'function') {
                const fallback=browserAssistantReadMcqSnippets();
                if (fallback.ok && fallback.sources.length) {
                    if (typeof browserAssistantCacheMcqSnippets === 'function') browserAssistantCacheMcqSnippets(fallback);
                    return fallback;
                }
            }
            if (attempt<2) await new Promise(resolve=>setTimeout(resolve,attempt===0?200:500));
        }
        throw new Error(lastError);
    }

    async function requestPracticeAnswer(question, runId, path, body) {
        return window.BrowserAssistantAnswerRequests.run({
            request:()=>apiRequest(path,'POST',body),
            active:()=>automation.running && automation.runId===runId,
            ready:()=>waitWhilePaused(runId),
            current:()=>{
                if (location.href!==body.url) return false;
                const fresh=getAuthorizedQuestion();
                return hasSameQuestionOptions(question,fresh) && (!question.visualSnapshot
                    || window.BrowserAssistantQuestionVisuals.fingerprint(fresh)===question.visualSnapshot);
            },
            onRetry:({attempt,attempts,message})=>{
                automation.state='RETRYING_REQUEST';
                automation.error=`Temporary answer service issue. Retrying ${attempt}/${attempts}: ${message}`;
                updateAutomationUI();
            },
            sleep:ms=>new Promise(resolve=>setTimeout(resolve,ms)),
        });
    }

    /**
     * Safely send a message to the background script.
     * Handles:
     *  - Extension context invalidated (after reload/update)
     *  - No response from background (unknown action)
     *  - Timeout (background hung)
     */
    function safeSendMessage(msg: AssistantMessage, timeoutMs = 10000): Promise<AssistantMessageResponse> {
        if (!extensionAlive) {
            return Promise.reject(new Error("Extension was reloaded — please refresh the page"));
        }
        return new Promise<AssistantMessageResponse>((resolve, reject) => {
            const timer = setTimeout(() => {
                reject(new Error("Background script did not respond (timeout)"));
            }, timeoutMs);
            try {
                chrome.runtime.sendMessage(msg, (response) => {
                    clearTimeout(timer);
                    if (chrome.runtime.lastError) {
                        const errMsg = chrome.runtime.lastError.message || "";
                        if (errMsg.includes("Extension context invalidated")) {
                            extensionAlive = false;
                        }
                        reject(new Error(errMsg || "Message failed"));
                    } else {
                        resolve(response);
                    }
                });
            } catch (e) {
                clearTimeout(timer);
                if (e.message && e.message.includes("Extension context invalidated")) {
                    extensionAlive = false;
                }
                reject(e);
            }
        });
    }

    // Route local API traffic through the extension service worker instead of
    // the page context, so visited sites cannot directly access the API.
    async function apiRequest(path: string, method = 'POST', body?: object) {
        let response = await safeSendMessage(
            { action: 'apiRequest', path, method, body },
            370000,
        );
        if (path !== '/health' && typeof response?.error === 'string' && response.error.startsWith('Cannot reach ')) {
            await new Promise(resolve => setTimeout(resolve, 900));
            response = await safeSendMessage(
                { action: 'apiRequest', path, method, body },
                370000,
            );
        }
        if (!response) throw new Error('Local server did not respond');
        if (response.error) {
            if (response.error.startsWith('Assistant server is offline') || response.error.startsWith('Cannot reach ')) setServerStatus(false);
            throw new Error(response.error);
        }
        if (path !== '/health' && response.status) setServerStatus(true);
        return response;
    }

    async function saveScanHistory(results, provider, scanType, language = null) {
        try {
            const response = await apiRequest('/history', 'POST', {
                scan_type: scanType,
                url: window.location.href,
                provider: provider || 'unknown',
                results: JSON.stringify(results),
                language,
            });
            if (!response.ok) throw new Error('History could not be saved');
        } catch (error) {
            // Answers remain available even if optional history persistence fails.
            console.warn('History save failed:', error.message);
        }
    }

    async function openHistory() {
        isHistoryOpen = true;
        render();
        renderHistoryLoading();
        try {
            const response = await apiRequest('/history', 'GET');
            if (!response.ok) throw new Error((response.data?.detail as string) || 'Could not load history');
            historyItems = response.data?.items || [];
            renderHistory();
        } catch (error) {
            renderHistoryError(error.message);
        }
    }

    async function clearHistory() {
        const button = document.getElementById('assistant-clear-history-btn') as HTMLButtonElement;
        if (button) { button.disabled = true; button.textContent = 'Clearing…'; }
        try {
            const response = await apiRequest('/history', 'DELETE');
            if (!response.ok) throw new Error('Could not clear history');
            historyItems = [];
            renderHistory();
        } catch (error) {
            renderHistoryError(error.message);
        }
    }

    // ── Server health check ───────────────────────────────────────────────────
    function setServerStatus(online: boolean, detail = '') {
        serverOnline = online;
        const dot = root.querySelector('.status-dot');
        if (!dot) return;
        dot.classList.remove('unknown', 'online', 'offline');
        dot.classList.add(online ? 'online' : 'offline');
        dot.setAttribute('title', detail || (online ? 'Server online' : 'Server offline'));
    }

    async function checkServer() {
        let online = false;
        let detail = '';
        try {
            const res = await apiRequest('/health', 'GET');
            online = res.ok && res.data?.status === 'ok';
            if (!online) {
                detail = res.status === 401
                    ? 'Access token rejected. Update it in the extension popup.'
                    : res.ok ? 'That address answered, but it is not the Browser Assistant API.'
                    : (res.data?.detail as string) || 'Server offline';
            }
            const version = res.data?.version;
            if (online && typeof version === 'string' && /^\d+(?:\.\d+){1,3}$/.test(version)) backendVersion = version;
        } catch (error) {
            // The next request can reconnect when the backend starts.
            detail = error.message?.includes('offline') ? 'Server offline' : (error.message || '');
        }
        if (!disposed) { setServerStatus(online, detail); updateAutomationUI(); }
    }

    // Check once on load
    checkServer();
    const backendStatusTimer = window.setInterval(() => {
        if (!document.hidden && !isCollapsed && (!serverOnline || (backendVersion && backendVersion !== extensionVersion))) {
            void checkServer();
        }
    }, 6000);
    lifecycle.signal.addEventListener('abort', () => window.clearInterval(backendStatusTimer), {once: true});

    // ── Smart text extraction ────────────────────────────────────────────────
    function extractSmartText() {
        const textLimit = ['code', 'mcq', 'aptitude'].includes(detectPracticeType()) ? 60000 : 12000;
        /**
         * Instead of grabbing ALL page text (which includes navigation, ads,
         * footers, etc.), this function extracts only question-relevant content.
         * Falls back to full body text if smart extraction finds nothing.
         */

        // A user-highlighted question is the strongest possible signal.
        const selectedText = window.getSelection?.().toString().trim();
        if (selectedText && selectedText.length >= 10) {
            console.log(`Using selected text: ${selectedText.length} chars`);
            return selectedText.substring(0, textLimit);
        }

        // Priority 1: Try to find the main content area
        const contentSelectors = [
            // Common question/problem containers
            '[class*="question"]',
            '[class*="problem"]',
            '[class*="challenge"]',
            '[class*="exercise"]',
            '[class*="quiz"]',
            '[class*="test-"]',
            '[class*="exam"]',
            '[class*="mcq"]',
            '[class*="task-"]',
            '[id*="question"]',
            '[id*="problem"]',
            '[id*="challenge"]',
            // Code editors and output areas
            '[class*="editor"]',
            '[class*="code-"]',
            '[class*="CodeMirror"]',
            '.cm-editor',
            '[class*="monaco"]',
            '[class*="ace_editor"]',
            // Common content wrappers
            'main',
            'article',
            '[role="main"]',
            '[class*="content-area"]',
            '[class*="main-content"]',
            '[class*="practice"]',
            '[class*="assessment"]',
        ];

        let smartText = '';
        const seen = new Set();
        const matchedNodes: Element[] = [];

        for (const selector of contentSelectors) {
            try {
                const elements = document.querySelectorAll(selector);
                elements.forEach(el => {
                    // Skip our own assistant UI or containers overlapping an already captured node.
                    if (el.closest('#assistant-root')) return;
                    if (matchedNodes.some(prev => prev === el || prev.contains(el) || el.contains(prev))) return;
                    const text = cleanedNodeText(el) || (el as HTMLElement).innerText?.trim();
                    if (text && text.length > 20 && !seen.has(text) && !smartText.includes(text)) {
                        seen.add(text);
                        matchedNodes.push(el);
                        smartText += text + '\n\n';
                    }
                });
            } catch (e) {
                // Selector might be invalid, skip
            }
        }

        // If smart extraction got meaningful content, use it
        if (smartText.length > 100) {
            console.log(`Smart extraction: ${smartText.length} chars from targeted selectors`);
            return smartText.substring(0, textLimit);
        }

        // Fallback: Use full body text but strip common noise
        console.log("Smart extraction fallback: using cleaned body text");
        return cleanBodyText(textLimit);
    }

    function cleanedNodeText(element: Element) {
        const clone = element.cloneNode(true) as HTMLElement;
        clone.querySelectorAll('script,style,noscript,template,input[type="password"],#assistant-root,.katex-html,annotation,annotation-xml,.ace_gutter,.ace_scrollbar,.ace_marker-layer,.ace_hidden-cursors,.ace_print-margin-layer,.ace_placeholder,textarea.ace_text-input,[aria-hidden="true"]').forEach(node => node.remove());
        clone.querySelectorAll('div,span').forEach(node => {
            if (!node.children.length && /^(?:n{10,}|X{10,})$/.test((node.textContent || '').trim())) node.remove();
        });
        clone.querySelectorAll('img[alt]').forEach(img => {
            const alt = (img.getAttribute('alt') || '').trim();
            const isFormulaImg = img.matches('.mwe-math-fallback-image-inline,.mwe-math-fallback-image-display,[class*="math" i],[class*="latex" i],[data-tex]')
                || /[=+\-*/^_{}\\]/.test(alt);
            if (isFormulaImg && alt && alt.length <= 200) img.replaceWith(` ${alt} `);
        });
        const liveEditors = element.querySelectorAll('.ace_editor,.CodeMirror,.monaco-editor,.cm-editor');
        [...clone.querySelectorAll('.ace_editor,.CodeMirror,.monaco-editor,.cm-editor')].forEach((block, index) => {
            const source = typeof browserAssistantCachedMcqSnippet === 'function'
                ? browserAssistantCachedMcqSnippet(liveEditors[index]) : undefined;
            if (typeof source === 'string') {
                block.textContent = '\n' + source + '\n';
                return;
            }
            const lines = [...block.querySelectorAll('.ace_line,.CodeMirror-line,.view-line,.cm-line')]
                .map(line => (line.textContent || '').replace(/\s+$/g, ''))
                .filter(Boolean);
            if (lines.length) block.textContent = '\n' + lines.join('\n') + '\n';
        });
        for (const mjx of clone.querySelectorAll('mjx-container')) {
            const mml = mjx.querySelector('mjx-assistive-mml');
            if (!mml) continue;
            for (const child of [...mjx.children]) {
                if (child !== mml && !child.contains(mml)) child.remove();
            }
        }
        clone.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
        clone.querySelectorAll('td,th').forEach(cell => cell.append(' | '));
        clone.querySelectorAll('tr,li').forEach(row => row.append('\n'));
        clone.querySelectorAll('pre,p,h1,h2,h3,h4,h5,h6').forEach(block => {
            block.prepend('\n');
            block.append('\n');
        });
        return (clone.textContent || '')
            .replace(/\r\n?/g, '\n')
            .replace(/\t/g, '    ')
            .replace(/(?<=\S) {2,}/g, ' ')
            .replace(/ +\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }

    function cleanBodyText(textLimit = 12000) {
        /**
         * Extract body text while removing common noise elements
         * (navigation, footer, ads, sidebars, etc.)
         */
        const noiseSelectors = [
            'script', 'style', 'noscript', 'template', 'input[type="password"]',
            'nav', 'footer', 'header',
            '[class*="sidebar"]', '[class*="nav"]',
            '[class*="footer"]', '[class*="header"]',
            '[class*="menu"]', '[class*="toolbar"]',
            '[class*="cookie"]', '[class*="banner"]',
            '[class*="advertisement"]', '[class*="ad-"]',
            '[class*="social"]', '[class*="share"]',
            '[role="navigation"]', '[role="banner"]',
            '[role="complementary"]',
            '#assistant-root',
        ];

        // Clone body to avoid modifying the real DOM
        const clone = document.body.cloneNode(true) as HTMLElement;

        // Remove noise elements from the clone
        noiseSelectors.forEach(sel => {
            try {
                clone.querySelectorAll(sel).forEach(el => el.remove());
            } catch (e) { /* skip invalid selectors */ }
        });

        // textContent works on detached nodes; innerText requires layout
        const text = cleanedNodeText(clone);
        return text.substring(0, textLimit);
    }

    // ── Panel open/close helpers (idempotent) ──────────────────────────────
    /**
     * OPEN the panel. Idempotent: if already open, does nothing.
     * Does NOT trigger a scan — just shows the UI.
     */
    function openPanel(source?: 'journal-ready') {
        if (source === 'journal-ready' && directRun?.type === 'Journal') return;
        if (!isCollapsed && !isHidden) return; // already open — no-op
        isHidden = false;
        isCollapsed = false;
        root.style.display = 'block';
        render();
        if (root.style.left && root.offsetWidth) {
            const rect = root.getBoundingClientRect();
            setPanelPosition(rect.left, rect.top);
        }
    }

    /**
     * CLOSE the panel. Idempotent: if already closed, does nothing.
     * Collapses to badge AND hides it completely.
     */
    function closePanel() {
        if (isCollapsed && isHidden) return; // already closed — no-op
        isCollapsed = true;
        isHidden = true;
        root.style.display = 'none';
    }

    function showAutomationNotice(message: string) {
        automationNotice = message;
        window.clearTimeout(noticeTimer);
        const element = document.getElementById('assistant-automation-notice') || document.createElement('div');
        element.id = 'assistant-automation-notice';
        element.setAttribute('role', 'status');
        element.textContent = message;
        if (!element.isConnected) document.body.appendChild(element);
        noticeTimer = window.setTimeout(() => { automationNotice = ''; element.remove(); }, 5000);
    }

    function saveDirectRun() {
        if (!directRun) return;
        const record = {...directRun, revision: ++directRun.revision};
        try {
            if (record.status === 'Running') sessionStorage.setItem(directRunKey, JSON.stringify(record));
            else sessionStorage.removeItem(directRunKey);
        } catch { /* Storage is optional for runs on the current document. */ }
        void apiRequest('/automation-history', 'PUT', record).then(response => {
            if (!response.ok) throw Error('History write failed');
        }).catch(() => {
            if (!directRun || directRun.id === record.id) showAutomationNotice('Automation history could not be saved.');
        });
    }

    function finishDirectRun(status: string) {
        if (!directRun) return;
        directRun.status = status;
        directRun.ended_at = new Date().toISOString();
        saveDirectRun();
        directRun = null;
        oneShotRunNotice = null;
    }

    function updateDirectRun() {
        if (!directRun || directRunStarting) return;
        const journal = directRun.type === 'Journal' ? window.BrowserAssistantJournal?.getState() : null;
        const current = journal || automation;
        const completed = Math.max(directRun.completed, current.completed || 0);
        const failed = Math.max(directRun.failed, journal ? 0 : automation.deferredQuestions?.size || 0);
        const changed = directRun.completed !== completed || directRun.failed !== failed;
        Object.assign(directRun, {completed, failed});
        if (current.running || ['STARTING_PRACTICE', 'OPENING_NEXT_PRACTICE'].includes(current.state)) {
            if (changed) saveDirectRun();
            return;
        }
        const status = current.state === 'COMPLETED' ? 'Completed' : current.state === 'STOPPED' ? 'Stopped' : 'Failed';
        if (status === 'Failed' && directRun.failed === 0) directRun.failed = 1;
        showAutomationNotice(status === 'Failed' ? (journal?.message || automation.error || 'Automation could not continue.')
            : oneShotRunNotice && status === 'Completed' ? oneShotRunNotice
            : 'Automation ' + status.toLowerCase() + '.');
        finishDirectRun(status);
    }

    function toggleDirectAutomation() {
        if (directRunStarting) return;
        const journal = window.BrowserAssistantJournal;
        if (journal?.matches() && journal.getState().running) {
            journal.pause(); updateAutomationUI(); return;
        }
        if (automation.running) {
            pauseOrResumeAutomation();
            return;
        }
        if (directRun) return;
        const context = getAutomationContext();
        const adapter = getAutomationAdapter(context);
        const question = getAuthorizedQuestion(context);
        const batch = location.origin === 'https://learning.ccbp.in' && /^\/problems-set\/?$/.test(location.pathname);
        const ide = window.BrowserAssistantCoding?.getOnlineIdeQuestion?.(document, location);
        const journalPage = Boolean(journal?.matches());
        const canNavigate = automationPolicy?.canExecute('navigate', context);
        const startPractice = !question && canNavigate && adapter?.getStartPractice?.(document);
        const waitingForInstructor = context.target.id === 'ccbp-learning-practice' && adapter?.isWaitingForInstructor?.(document);
        const type = journalPage ? 'Journal' : batch && canNavigate ? 'Batch Coding'
            : question?.type === 'code' || (ide && canNavigate) ? 'Coding'
            : waitingForInstructor ? 'Quiz'
            : question || startPractice ? (/quiz/i.test(location.pathname) ? 'Quiz' : 'MCQ')
            : null;
        if (!type) { showAutomationNotice('Automation is unavailable on this page.'); return; }
        const progress = document.querySelector('[data-practice-quiz] #progress')?.textContent;
        const total = type === 'Journal' || type === 'Coding' ? 1 : Number(progress?.match(/\bof\s+(\d+)/i)?.[1]) || null;
        directRun = {id: crypto.randomUUID(), type, url: location.origin + location.pathname,
            started_at: new Date().toISOString(), ended_at: null, total, completed: 0, failed: 0, status: 'Running', revision: 0};
        directRunStarting = true;
        saveDirectRun();
        const started = startPracticeAutomation();
        directRunStarting = false;
        updateDirectRun();
        void started.catch(error => {
            automation.error = error.message || 'Automation could not start.';
            stopAutomation('ERROR');
        });
    }

    function handleAutomationShortcut(e: KeyboardEvent, isTyping = false) {
        if (isTyping || e.repeat || e.isComposing || e.defaultPrevented || !e.altKey || e.ctrlKey || e.metaKey
            || (e.code !== 'KeyA' && String(e.key).toLowerCase() !== 'a')) return false;
        e.preventDefault();
        e.stopPropagation();
        toggleDirectAutomation();
        return true;
    }

    // ⇧4 (Shift + ₹ on keyboards that print it there) answers only the question
    // currently shown on this screen. The physical Digit4 code is layout-stable
    // across macOS, Windows and Linux; Shift alone is required, so ⌘⇧4 (screenshot)
    // and ⌃/⌥/⌘ combinations never trigger it.
    function isSingleQuestionShortcut(e: KeyboardEvent) {
        return !e.repeat && !e.isComposing && !e.defaultPrevented
            && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey
            && (e.code === 'Digit4' || e.key === '₹');
    }

    // ⇧3 selects the correct answer without submitting it.
    function isSelectAnswerShortcut(e: KeyboardEvent) {
        return !e.repeat && !e.isComposing && !e.defaultPrevented
            && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey
            && e.code === 'Digit3';
    }

    // Radio and checkbox focus is normal after an option click; Shift+4 and
    // Shift+3 must still work there. Real text targets keep typing their
    // `$`/`₹`/`#`.
    function typingBlocksSingleQuestion(isTyping: boolean) {
        if (!isTyping) return false;
        const active = document.activeElement as HTMLElement | null;
        return !(active instanceof HTMLInputElement
            && (active.type === 'radio' || active.type === 'checkbox'));
    }

    function handleSingleQuestionShortcut(e: KeyboardEvent, isTyping = false) {
        if (!isSingleQuestionShortcut(e) || typingBlocksSingleQuestion(isTyping)) return false;
        e.preventDefault();
        e.stopPropagation();
        startSingleQuestionAutomation();
        return true;
    }

    function handleSelectAnswerShortcut(e: KeyboardEvent, isTyping = false) {
        if (!isSelectAnswerShortcut(e) || typingBlocksSingleQuestion(isTyping)) return false;
        e.preventDefault();
        e.stopPropagation();
        startSelectAnswerAutomation();
        return true;
    }

    /** Shared guards for the Shift+4 and Shift+3 runs; shows the reason when null. */
    function singleQuestionRunTarget() {
        if (directRunStarting) return null;
        const journal = window.BrowserAssistantJournal;
        if (automation.running) {
            showAutomationNotice('Automation is already running. Pause or stop it before solving a single question.');
            return null;
        }
        if (directRun) return null; // An unfinished recorded run exists; Alt+A owns it.
        if (journal?.matches()) {
            showAutomationNotice('Journal pages use Alt+A; Shift+4 answers option questions only.');
            return null;
        }
        const coding = window.BrowserAssistantCoding;
        if (coding?.getQuestion(document) || coding?.getOnlineIdeQuestion?.(document, location)) {
            showAutomationNotice('Shift+4 answers option questions only; coding problems use Alt+A.');
            return null;
        }
        const context = getAutomationContext();
        const adapter = getAutomationAdapter(context);
        if (context.mode !== 'FULL' || !adapter
            || !automationPolicy.canExecute('select', context)
            || !automationPolicy.canExecute('validate', context)
            || !automationPolicy.canExecute('submit', context)) {
            showAutomationNotice('This page is not available for automation.');
            return null;
        }
        const question = getAuthorizedQuestion(context);
        if (!question) {
            showAutomationNotice('No question is visible on this screen.');
            return null;
        }
        return question;
    }

    function beginSingleQuestionRun(options: {oneShot?: boolean; selectOnly?: boolean}) {
        const type = /quiz/i.test(location.pathname) ? 'Quiz' : 'MCQ';
        directRun = {id: crypto.randomUUID(), type, url: location.origin + location.pathname,
            started_at: new Date().toISOString(), ended_at: null, total: 1, completed: 0, failed: 0,
            status: 'Running', revision: 0};
        oneShotRunNotice = options.selectOnly ? SELECT_ONLY_NOTICE : null;
        directRunStarting = true;
        saveDirectRun();
        const started = startPracticeAutomation(options);
        directRunStarting = false;
        updateDirectRun();
        void started.catch(error => {
            automation.error = error.message || 'The single-question run could not start.';
            stopAutomation('ERROR');
        });
    }

    /** Shift+4: solve and submit the question on screen, then stop. */
    function startSingleQuestionAutomation() {
        if (!singleQuestionRunTarget()) return;
        beginSingleQuestionRun({oneShot: true});
    }

    /** Shift+3: tick the correct answer and leave Submit untouched. */
    function startSelectAnswerAutomation() {
        if (!singleQuestionRunTarget()) return;
        beginSingleQuestionRun({oneShot: true, selectOnly: true});
    }

    // ⌃⇧ chords: Control + Shift. Control never rewrites the typed character,
    // so the physical key code arrives intact on every macOS keyboard layout.
    function isControlShiftChord(e: KeyboardEvent, letter: string) {
        return !e.repeat && !e.isComposing && !e.defaultPrevented
            && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey
            && (e.code === `Key${letter}` || String(e.key).toUpperCase() === letter);
    }

    const panelActions = ['open', 'close', 'vision', 'minimal'] as const;
    let lastPanelGesture = {action: '', source: '', at: -Infinity};

    /** Shared by the page chords, the popup buttons and the browser commands. */
    function panelCommand(action: string, source: 'keyboard' | 'command' | 'popup' = 'keyboard') {
        if (!(panelActions as readonly string[]).includes(action)) return false;
        // A registered Chrome command can arrive alongside the same keydown that
        // triggered it. Run the gesture once, but never swallow a repeat from the
        // same source, so pressing the key twice still toggles twice.
        const now = performance.now();
        if (action === lastPanelGesture.action && source !== lastPanelGesture.source
            && now - lastPanelGesture.at < 300) {
            // Consume the echo so an intentional repeat from the same source
            // still runs the action.
            lastPanelGesture = {action, source, at: now};
            return true;
        }
        lastPanelGesture = {action, source, at: now};
        if (action === 'open') openPanel();
        else if (action === 'close') closePanel();
        else if (action === 'vision') {openPanel(); void visionScan();}
        else {isMinimalMode = !isMinimalMode; render();}
        return true;
    }

    /** ⌃⇧O open · ⌃⇧X close · ⌃⇧S vision scan · ⌃⇧M minimal mode. */
    function handlePanelShortcut(e: KeyboardEvent) {
        if (panelToken) return false; // the detached panel window owns its shortcuts
        // Resolve the chord once: preventDefault() below would make a second
        // match fail, because the matcher ignores already-prevented events.
        const letter = (['O', 'X', 'S', 'M'] as const).find(key => isControlShiftChord(e, key));
        if (!letter) return false;
        e.preventDefault();
        e.stopPropagation();
        return panelCommand({O: 'open', X: 'close', S: 'vision', M: 'minimal'}[letter], 'keyboard');
    }

    // Browser commands (chrome://extensions/shortcuts) and the popup buttons
    // reach the page even when a site swallows keydown events or focus is in an
    // iframe. Only this extension can send them.
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
        const action = typeof request?.action === 'string' ? request.action : '';
        if (!action.startsWith('panel:')) return false;
        if (sender.id !== chrome.runtime.id || panelToken) return false;
        if (!panelCommand(action.slice(6), 'command')) return false;
        sendResponse({ok: true});
        return false;
    });

    // ── Keyboard shortcuts ────────────────────────────────────────────────────
    document.addEventListener('keydown', (e) => {
        // Block held-key auto-repeat to prevent rapid-fire race conditions
        if (e.repeat || e.isComposing) return;
        if (panelToken && (e.key === '`' || e.key === ']' || e.key === '[')) return;
        const active = document.activeElement;
        const isTyping =
            active instanceof HTMLInputElement ||
            active instanceof HTMLTextAreaElement ||
            active instanceof HTMLSelectElement ||
            (active as HTMLElement)?.isContentEditable ||
            active?.getAttribute?.('role') === 'textbox';
        const editorSelector = 'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],.monaco-editor,.CodeMirror,.ace_editor';
        const shortcutTyping = isTyping
            || Boolean((active as Element | null)?.closest?.(editorSelector))
            || e.composedPath().some(node => node instanceof Element && node.matches(editorSelector));
        if (handleSelectAnswerShortcut(e, shortcutTyping)) return;
        if (handleSingleQuestionShortcut(e, shortcutTyping)) return;
        if (handleAutomationShortcut(e, shortcutTyping)) return;
        if (handlePanelShortcut(e)) return;
        if (isControlShiftChord(e, 'H')) {
            e.preventDefault();
            e.stopPropagation();
            togglePanicHide();
            return;
        }
        if (!e.repeat && !e.isComposing && !e.defaultPrevented && e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && e.code === 'Space' && !shortcutTyping) {
            e.preventDefault();
            e.stopPropagation();
            automationSpeed = 'human';
            chrome?.storage?.local?.set?.({ assistantAutomationSpeed: 'human' });
            showAutomationNotice('Automation speed: Human (~55 WPM)');
            void pushOverlayState();
            return;
        }
        if (!e.repeat && !e.isComposing && !e.defaultPrevented && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey) {
            if (e.code === 'KeyH') {
                e.preventDefault();
                e.stopPropagation();
                toggleStealthMode();
                return;
            }
            if (e.code === 'KeyC') {
                e.preventDefault();
                e.stopPropagation();
                void solveScreenCapture();
                return;
            }
        }

        if (isTyping) return;
        // Bare keys are unmodified only: ⌘[ / ⌘] must keep navigating history.
        if (e.altKey || e.ctrlKey || e.metaKey) return;

        switch (e.key) {
            // ── ` = OPEN panel ──
            case '`':
                e.preventDefault();
                e.stopPropagation();
                openPanel();
                break;

            // ── ] = CLOSE panel ──
            case ']':
                e.preventDefault();
                e.stopPropagation();
                closePanel();
                break;

            // ── \ = Vision scan (opens + scans screenshot) ──
            case '\\':
                e.preventDefault();
                e.stopPropagation();
                openPanel();
                visionScan();
                break;

            // ── [ = Toggle minimal mode ──
            case '[':
                e.preventDefault();
                e.stopPropagation();
                isMinimalMode = !isMinimalMode;
                render();
                break;
        }
    }, {capture:true,signal:lifecycle.signal});

    // ── Vision scan ───────────────────────────────────────────────────────────
    async function visionScan(continueExistingScan = false, requestedLanguage = null, practiceType = selectedMode) {
        if (isScanning && !continueExistingScan) return;
        const scanWasAlreadyRunning = isScanning;
        isScanning = true;
        isCollapsed = false;
        render();
        setLoading("Capturing screen…");

        let timeoutId;
        let panelVisibility = '';
        const countdownVisibility = journalCountdownBadge?.style.visibility;
        try {
            // Keep extension UI out of the captured screenshot.
            panelVisibility = root.style.visibility;
            root.style.visibility = 'hidden';
            if (journalCountdownBadge) journalCountdownBadge.style.visibility = 'hidden';
            const context = await prepareVisionQuestionContext();
            if (!context.question && typeof window !== 'undefined' && window.BrowserAssistantJournal?.matches?.()
                && !window.BrowserAssistantCoding?.getQuestion?.(document)
                && !window.BrowserAssistantCoding?.getOnlineIdeQuestion?.(document, location)) {
                throw new Error(/^\/modules\/reflective-journal\//.test(location.pathname)
                    ? 'This is a Reflective Journal page. Switch to the QA CONTROL tab or click "Fill & Submit Journal" to complete it.'
                    : 'No question is open on this Assessments list. Open an ongoing quiz first to scan it, or switch to the QA CONTROL tab (Alt+Shift+J) for Reflective Journals.');
            }
            const visuals = window.BrowserAssistantQuestionVisuals;
            let images;
            if (context.question && visuals?.nodes(context.question).length) {
                setLoading('Reading complete question illustrations…');
                const snapshot = await visuals.capture(context.question, safeSendMessage);
                images = snapshot.images;
                context.visualSnapshot = snapshot.fingerprint;
            } else {
                if (!panelToken) await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                const response = await safeSendMessage({ action: "captureVisibleTab", url: context.url });
                if (!response?.dataUrl || response.error) throw new Error(response?.error || 'Screenshot capture failed');
                images = [response.dataUrl];
            }
            root.style.visibility = panelVisibility;
            if (journalCountdownBadge) journalCountdownBadge.style.visibility = countdownVisibility;
            await assertVisionQuestionCurrent(context);
            setLoading("Analyzing and cross-checking…");

            const resolvedPracticeType = context.question ? (practiceType === 'aptitude' ? 'aptitude' : 'mcq') : practiceType;
            const res = await apiRequest('/solve-vision', 'POST', {
                image: images[0], images: images.slice(1), text: context.text,
                url: context.url,
                practice_type: resolvedPracticeType,
                language: context.question ? undefined : requestedLanguage,
                verify_answer: true,
            });

            if (!res.ok) {
                const err = res.data || {};
                const msg = typeof err.detail === 'string' ? err.detail : (err.detail?.message || err.message || 'Vision server error');
                throw new Error(msg);
            }

            const data = res.data;
            await assertVisionQuestionCurrent(context);
            let parsed;
            try {
                parsed = JSON.parse(data.results);
            } catch (e) {
                throw new Error('Vision returned an invalid answer format. Please scan a clear, complete question again.');
            }
            if (!Array.isArray(parsed) || !parsed.length) throw new Error('The complete question could not be read. No guessed answer was returned.');
            assertVerifiedScanAnswers(parsed, data.answer_verified, context.question);
            if (parsed.some(item => item?.type === 'code') && data.code_reviewed !== true) {
                throw new Error('The code has not passed review against the screenshot.');
            }
            displayResults(parsed, data.provider);
        } catch (error) {
            if (timeoutId) clearTimeout(timeoutId);
            console.error("Vision scan error:", error);
            const msg = error.name === 'AbortError'
                ? "Request timed out — server may be busy, please try again"
                : error.message;
            showError(`Vision Error: ${msg}`);
        } finally {
            root.style.visibility = panelVisibility;
            if (journalCountdownBadge) journalCountdownBadge.style.visibility = countdownVisibility;
            // Text Scan can hand off to Vision without a visible error. In that
            // case, leave its in-progress state for the caller to clear.
            if (!scanWasAlreadyRunning) {
                isScanning = false;
                updateScanControls();
            }
        }
    }

    function assertVerifiedScanAnswers(results, verified, question) {
        if (question && (!Array.isArray(results) || results.length !== 1 || results[0]?.type !== 'mcq')) {
            throw new Error('Expected one verified answer for the current question.');
        }
        if (!Array.isArray(results) || !results.some(item => item?.type === 'mcq')) return;
        if (verified !== true) {
            throw new Error('Answer verification is required. Restart the updated Browser Assistant backend.');
        }
        if (question && question.type !== 'short-answer' && question.type !== 'ordering'
            && !answerIndexesFromResult(results, question).length) {
            throw new Error('The verified answer did not match the displayed options exactly.');
        }
    }

    async function prepareVisionQuestionContext() {
        const context: {
            url: string;
            text: string;
            question: ReturnType<typeof getAuthorizedQuestion>;
            visualSnapshot?: string;
            codeSnapshot?: string;
        } = {url: location.href, text: '', question: getAuthorizedQuestion()};
        if (!context.question || context.question.type === 'code') {
            context.question = null;
            return context;
        }
        let sources = [];
        if (location.origin === 'https://learning.ccbp.in' && document.querySelector('.ace_editor,.monaco-editor,.CodeMirror')) {
            let snapshot = await safeSendMessage({action:'mcqSnippets'});
            if (!snapshot?.ok && typeof browserAssistantReadMcqSnippets === 'function') snapshot = browserAssistantReadMcqSnippets();
            if (!snapshot?.ok || !snapshot.sources?.length) throw new Error('Complete option code could not be read. No answer was guessed from partial lines.');
            if (typeof browserAssistantCacheMcqSnippets === 'function') browserAssistantCacheMcqSnippets(snapshot);
            const fresh = getAuthorizedQuestion();
            if (!hasSameQuestionOptions(context.question, fresh)) throw new Error('Question changed while loading. Please scan again.');
            context.question = fresh;
            context.codeSnapshot = JSON.stringify(snapshot.editorSources || snapshot.sources);
            sources = snapshot.sources;
        }
        const question = context.question;
        const ordering = question.type === 'ordering';
        const missingSources = sources.filter(source => !question.text.includes(source.trim()));
        const extraSources = sources.length ? (missingSources.length ? missingSources : sources) : [];
        context.text = `${question.text}\n${extraSources.length ? 'Complete code snippets:\n' + extraSources.join('\n\n') + '\n' : ''}`
            + (ordering ? 'Reorder ALL items. Return the complete permutation as a JSON array of 1-based item numbers.'
                : question.type === 'short-answer' ? 'Free response: return only the exact value.'
                : question.selectionType === 'multiple' ? 'Select ALL correct options.' : 'Select one answer.')
            + '\n' + question.options.map((option,index)=>{
                if (ordering) return `${index + 1}. ${option.text}`;
                // The page often prints the label inside the option text
                // ("A) 11"); do not hand the model "A. A) 11".
                const own = String.fromCharCode(65 + index);
                const text = option.text.replace(new RegExp(`^\\s*(?:option\\s+)?${own}\\s*[:.)-]\\s+`, 'i'), '');
                return `${own}. ${text}`;
            }).join('\n');
        return context;
    }

    async function assertVisionQuestionCurrent(context) {
        if (context.url !== location.href) throw new Error('Page changed while scanning. Please scan the current question again.');
        if (!context.question) return;
        const fresh = getAuthorizedQuestion();
        if (!hasSameQuestionOptions(context.question, fresh)
            || (context.visualSnapshot && window.BrowserAssistantQuestionVisuals.fingerprint(fresh) !== context.visualSnapshot)) {
            throw new Error('Question or illustration changed while scanning. Please scan again.');
        }
        if (context.codeSnapshot) {
            const snapshot = await safeSendMessage({action:'mcqSnippets'});
            if (!snapshot?.ok || JSON.stringify(snapshot.editorSources || snapshot.sources) !== context.codeSnapshot) {
                throw new Error('The complete code changed while scanning. Please scan again.');
            }
        }
    }

    // ── Page text scan ────────────────────────────────────────────────────────
    async function scanPage() {
        if (isScanning) return;
        isScanning = true;

        isCollapsed = false;
        render();
        setLoading("Solving…");

        const practiceType = detectPracticeType();
        console.log("Scanning… mode:", practiceType);

        let timeoutId;
        try {
            const context = await prepareVisionQuestionContext();
            const question = context.question;
            const visuals = window.BrowserAssistantQuestionVisuals;
            let res;
            if (question && visuals?.nodes(question).length) {
                setLoading('Reading complete question illustrations…');
                await visuals.requireBackend(apiRequest, visuals.nodes(question).length);
                const snapshot = await visuals.capture(question, safeSendMessage);
                context.visualSnapshot = snapshot.fingerprint;
                await assertVisionQuestionCurrent(context);
                res = await apiRequest('/solve-vision', 'POST', {
                    image:snapshot.images[0], images:snapshot.images.slice(1),
                    text:context.text,
                    url:location.href,
                    practice_type: practiceType === 'aptitude' ? 'aptitude' : 'mcq',
                    verify_answer:true,
                });
            } else {
                const codingQuestion = !question && ['code', 'auto'].includes(practiceType)
                    ? window.BrowserAssistantCoding?.getQuestion?.(document) : null;
                const onlineIdeQuestion = !question && !codingQuestion && ['code', 'auto'].includes(practiceType)
                    ? window.BrowserAssistantCoding?.getOnlineIdeQuestion?.(document, location) : null;
                if (!question && !codingQuestion && !onlineIdeQuestion
                    && typeof window !== 'undefined' && window.BrowserAssistantJournal?.matches?.()) {
                    throw new Error(/^\/modules\/reflective-journal\//.test(location.pathname)
                        ? 'This is a Reflective Journal page. Switch to the QA CONTROL tab or click "Fill & Submit Journal" to complete it.'
                        : 'No question is open on this Assessments list. Open an ongoing quiz first to scan it, or switch to the QA CONTROL tab (Alt+Shift+J) for Reflective Journals.');
                }
                const activeCoding = codingQuestion || (onlineIdeQuestion ? {
                    text: `${onlineIdeQuestion.text}\n\nGenerate complete Node.js solution code using the stated database, schema, routes, and module format.`,
                    language: 'javascript',
                    editorSelector: null,
                } : null);
                const webProject = activeCoding?.language === 'web';
                let starterCode = '';
                if (activeCoding && !webProject && activeCoding.editorSelector) {
                    try {
                        const original = await safeSendMessage({
                            action: 'codingEditor', operation: 'read', selector: activeCoding.editorSelector,
                        });
                        if (original?.ok && typeof original.value === 'string') starterCode = original.value;
                    } catch {}
                }
                const resolvedPracticeType = question
                    ? (practiceType === 'aptitude' ? 'aptitude' : 'mcq')
                    : (activeCoding ? 'code' : practiceType);
                const codingScan = resolvedPracticeType === 'code';
                const scanText = question ? context.text : activeCoding ? activeCoding.text : extractSmartText();
                const needsVisualDiagram = !question && !activeCoding && typeof visionScan === 'function'
                    && typeof document.querySelectorAll === 'function'
                    && /\b(?:figure|diagram|graph|chart|histogram|pie\s+chart|bar\s+graph|scatter|circuit|shaded\s+region|in\s+the\s+given\s+(?:image|figure|diagram|chart|graph))\b/i.test(scanText)
                    && [...document.querySelectorAll('img,svg,canvas')].some(node => {
                        if (node.closest('#assistant-root,nav,aside')) return false;
                        const rect = node.getBoundingClientRect?.();
                        return Boolean(rect && rect.width > 100 && rect.height > 80);
                    });
                if (needsVisualDiagram) {
                    setLoading("Diagram detected — scanning visual view…");
                    await visionScan(true, null, practiceType);
                    return;
                }
                res = await apiRequest('/solve', 'POST', {
                    text: scanText,
                    url: context.url,
                    practice_type: resolvedPracticeType,
                    ...(activeCoding?.language ? { language: activeCoding.language } : {}),
                    ...(starterCode ? { starter_code: starterCode } : {}),
                    verify_answer: !codingScan,
                    review_before_submit: codingScan && !webProject,
                });
            }

            if (!res.ok) {
                const err = res.data || {};
                if (res.status === 422 && err.detail?.code === 'no_readable_question') {
                    console.info('No usable page text; automatically falling back to Vision scan.');
                    setLoading("Text isn't readable — analyzing the visible screen…");
                    await visionScan(true, practiceType === 'code' ? err.detail?.language : null, practiceType);
                    return;
                }
                const msg = typeof err.detail === 'string' ? err.detail : (err.detail?.message || err.message || 'Backend error');
                throw new Error(msg);
            }

            const data = res.data;
            await assertVisionQuestionCurrent(context);
            let parsed;
            try {
                parsed = JSON.parse(data.results);
            } catch (e) {
                if (question || practiceType !== 'code') throw new Error('The server returned an invalid answer format.');
                const raw = data.results || "";
                const optMatch = raw.match(/Option\s+([A-D])\s*[:\s]+(.+?)(?:\.|$)/i);
                if (optMatch) {
                    parsed = [{ type: "mcq", question: "Question", reasoning: "", answer: `Option ${optMatch[1].toUpperCase()}: ${optMatch[2].trim()}` }];
                } else {
                    parsed = [{ type: "mcq", question: "Result", reasoning: "", answer: raw.substring(0, 200) }];
                }
            }
            assertVerifiedScanAnswers(parsed, data.answer_verified, question);
            displayResults(parsed, data.provider);
        } catch (error) {
            if (timeoutId) clearTimeout(timeoutId);
            console.error("Scan error:", error);
            if (error.name === 'AbortError') {
                showError("Request timed out — server may be busy, please try again");
            } else {
                showError(`Error: ${error.message}`);
            }
        } finally {
            isScanning = false;
            updateScanControls();
        }
    }

    // ── Helpers ───────────────────────────────────────────────────────────────
    function setLoading(msg) {
        const c = document.getElementById('assistant-results');
        if (c) {
            c.innerHTML = `<div class="assistant-loading"><div class="assistant-spinner"></div>${escapeHtml(msg)}</div>`;
        } else {
            lastResultSummary = "WAIT";
            render();
        }
    }

    // Result rendering happens before the async scan finishes. Do not re-render
    // the panel afterwards (that would erase the result); just unlock its
    // buttons so the next Text or Vision scan works immediately.
    function updateScanControls() {
        for (const id of ['assistant-scan-btn', 'assistant-vision-btn', 'assistant-capture-btn']) {
            const button = document.getElementById(id) as HTMLButtonElement;
            if (button) button.disabled = isScanning;
        }
    }

    function applyStealthClass() {
        root.classList.toggle('assistant-stealth', isStealthMode);
    }

    function toggleStealthMode() {
        isStealthMode = !isStealthMode;
        applyStealthClass();
        chrome?.storage?.local?.set?.({ assistantStealthMode: isStealthMode });
        if (isPanicHidden) {
            isPanicHidden = false;
            openPanel();
            return;
        }
        if (isHidden) {
            openPanel();
            return;
        }
        render();
    }

    function applyPanicHide(hidden: boolean) {
        isPanicHidden = hidden;
        if (isPanicHidden) {
            root.style.display = 'none';
            if (journalCountdownBadge) journalCountdownBadge.style.display = 'none';
            return;
        }
        if (journalCountdownBadge) journalCountdownBadge.style.display = '';
        if (isHidden) {
            openPanel();
        } else {
            root.style.display = 'block';
            render();
        }
    }

    function togglePanicHide() {
        const next = !isPanicHidden;
        chrome?.storage?.local?.set?.({ assistantGlobalHide: next });
        applyPanicHide(next);
    }

    function selectScreenRegion(): Promise<{ x: number; y: number; width: number; height: number } | null> {
        return new Promise((resolve) => {
            const overlay = document.createElement('div');
            overlay.id = 'assistant-snip-overlay';
            overlay.innerHTML = `
                <div class="assistant-snip-hint">Drag to capture region · Click for full screen · Esc to cancel</div>
                <div class="assistant-snip-box" hidden></div>
                <div class="assistant-snip-dims" hidden></div>
            `;
            const box = overlay.querySelector('.assistant-snip-box') as HTMLElement;
            const dims = overlay.querySelector('.assistant-snip-dims') as HTMLElement;
            let startX = 0;
            let startY = 0;
            let dragging = false;

            const cleanup = (result: { x: number; y: number; width: number; height: number } | null) => {
                window.removeEventListener('keydown', onKeyDown, true);
                overlay.remove();
                resolve(result);
            };

            const onKeyDown = (event: KeyboardEvent) => {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    cleanup(null);
                }
            };

            overlay.addEventListener('contextmenu', (event) => {
                event.preventDefault();
                cleanup(null);
            });

            overlay.addEventListener('pointerdown', (event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                dragging = true;
                startX = event.clientX;
                startY = event.clientY;
                box.hidden = false;
                dims.hidden = false;
                box.style.left = `${startX}px`;
                box.style.top = `${startY}px`;
                box.style.width = '0px';
                box.style.height = '0px';
                overlay.setPointerCapture(event.pointerId);
            });

            overlay.addEventListener('pointermove', (event) => {
                if (!dragging) return;
                const x = Math.min(startX, event.clientX);
                const y = Math.min(startY, event.clientY);
                const width = Math.abs(event.clientX - startX);
                const height = Math.abs(event.clientY - startY);
                box.style.left = `${x}px`;
                box.style.top = `${y}px`;
                box.style.width = `${width}px`;
                box.style.height = `${height}px`;
                dims.textContent = `${Math.round(width)} × ${Math.round(height)}`;
                dims.style.left = `${Math.min(window.innerWidth - 96, x + width + 8)}px`;
                dims.style.top = `${Math.max(8, y - 26)}px`;
            });

            overlay.addEventListener('pointerup', (event) => {
                if (!dragging) return;
                dragging = false;
                const x = Math.min(startX, event.clientX);
                const y = Math.min(startY, event.clientY);
                const width = Math.abs(event.clientX - startX);
                const height = Math.abs(event.clientY - startY);
                if (width < 8 || height < 8) {
                    cleanup({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
                } else {
                    cleanup({ x, y, width, height });
                }
            });

            window.addEventListener('keydown', onKeyDown, true);
            document.body.appendChild(overlay);
        });
    }

    function cropScreenshot(dataUrl: string, rect: { x: number; y: number; width: number; height: number }): Promise<string> {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => {
                const isFull = rect.x === 0 && rect.y === 0
                    && Math.abs(rect.width - window.innerWidth) <= 2
                    && Math.abs(rect.height - window.innerHeight) <= 2;
                if (isFull) {
                    resolve(dataUrl);
                    return;
                }
                const scaleX = img.naturalWidth / Math.max(1, window.innerWidth);
                const scaleY = img.naturalHeight / Math.max(1, window.innerHeight);
                const sx = Math.max(0, Math.round(rect.x * scaleX));
                const sy = Math.max(0, Math.round(rect.y * scaleY));
                const sw = Math.max(1, Math.min(img.naturalWidth - sx, Math.round(rect.width * scaleX)));
                const sh = Math.max(1, Math.min(img.naturalHeight - sy, Math.round(rect.height * scaleY)));
                const canvas = document.createElement('canvas');
                canvas.width = sw;
                canvas.height = sh;
                const ctx = canvas.getContext('2d');
                if (!ctx) {
                    resolve(dataUrl);
                    return;
                }
                ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
                resolve(canvas.toDataURL('image/png'));
            };
            img.onerror = () => reject(new Error('Could not process captured screenshot.'));
            img.src = dataUrl;
        });
    }

    async function solveScreenCapture() {
        if (isScanning) return;
        const panelVisibility = root.style.visibility;
        const countdownVisibility = journalCountdownBadge?.style.visibility;
        let restored = false;
        const restoreVisibility = () => {
            if (restored) return;
            restored = true;
            root.style.visibility = panelVisibility;
            if (journalCountdownBadge) journalCountdownBadge.style.visibility = countdownVisibility || '';
        };

        try {
            root.style.visibility = 'hidden';
            if (journalCountdownBadge) journalCountdownBadge.style.visibility = 'hidden';
            const rect = await selectScreenRegion();
            if (!rect) {
                restoreVisibility();
                return;
            }
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const response = await safeSendMessage({ action: 'captureVisibleTab', url: location.href });
            if (!response?.dataUrl || response.error) {
                throw new Error(response?.error || 'Screenshot capture failed');
            }
            const cropped = await cropScreenshot(response.dataUrl, rect);
            restoreVisibility();

            isScanning = true;
            isHidden = false;
            isCollapsed = false;
            isPanicHidden = false;
            if (selectedTab === 'qa') selectedTab = selectedMode;
            root.style.display = 'block';
            render();
            setLoading('Analyzing screen capture…');

            const res = await apiRequest('/solve-capture', 'POST', {
                image: cropped,
                url: location.href,
                prompt: capturePromptText,
                language: captureLanguage || undefined,
            });
            if (!res.ok) {
                const err = res.data || {};
                const msg = typeof err.detail === 'string' ? err.detail : (err.detail?.message || err.message || 'Capture analysis error');
                throw new Error(msg);
            }
            const data = (res.data || {}) as {
                type?: string; title?: string; language?: string; approach?: string;
                time_complexity?: string; space_complexity?: string; code?: string;
                answer?: string; provider?: string;
                files?: Array<{ filename?: string; language?: string; code?: string }>;
            };
            const formatted = Array.isArray(data.files) && data.files.length > 0
                ? data.files.map((f, idx) => ({
                    type: 'code',
                    title: f.filename || `File ${idx + 1}`,
                    language: f.language || data.language || '',
                    approach: idx === 0 ? (data.approach || '') : '',
                    time_complexity: idx === 0 ? (data.time_complexity || '') : '',
                    space_complexity: idx === 0 ? (data.space_complexity || '') : '',
                    code: f.code || '',
                }))
                : [{
                    type: data.type === 'code' || data.code ? 'code' : 'explain',
                    title: data.title || 'Screen Capture',
                    language: data.language || '',
                    approach: data.approach || '',
                    time_complexity: data.time_complexity || '',
                    space_complexity: data.space_complexity || '',
                    code: data.code || '',
                    question: data.title || 'Screen Capture Analysis',
                    answer: data.answer || '',
                    reasoning: data.approach || '',
                }];
            displayResults(formatted, data.provider || 'vision-capture');
        } catch (error) {
            restoreVisibility();
            isHidden = false;
            isCollapsed = false;
            root.style.display = 'block';
            render();
            showError(`Capture Error: ${error.message}`);
        } finally {
            restoreVisibility();
            isScanning = false;
            updateScanControls();
        }
    }

    function showError(msg) {
        void pushOverlayState({ error: String(msg || '') });
        const c = document.getElementById('assistant-results');
        if (c) {
            const errorDiv = document.createElement('div');
            errorDiv.className = 'assistant-error';
            errorDiv.textContent = msg;
            c.innerHTML = '';
            c.appendChild(errorDiv);
        } else {
            lastResultSummary = "ERR";
            render();
        }
    }

    function renderHistoryLoading() {
        const container = document.getElementById('assistant-results');
        if (container) {
            container.innerHTML = '<div class="assistant-loading"><div class="assistant-spinner"></div>Loading scan history…</div>';
        }
    }

    function renderHistoryError(message) {
        const container = document.getElementById('assistant-results');
        if (!container) return;
        container.innerHTML = '';
        const error = document.createElement('div');
        error.className = 'assistant-error';
        error.textContent = `History Error: ${message}`;
        const retry = document.createElement('button');
        retry.className = 'assistant-history-btn';
        retry.textContent = 'Retry history';
        retry.onclick = openHistory;
        container.append(error, retry);
    }

    function renderHistory() {
        const container = document.getElementById('assistant-results');
        if (!container || !isHistoryOpen) return;
        container.innerHTML = '';

        const header = document.createElement('div');
        header.className = 'assistant-history-header';
        const title = document.createElement('strong');
        title.textContent = 'Recent scans';
        const actions = document.createElement('div');
        const back = document.createElement('button');
        back.className = 'assistant-history-action';
        back.textContent = 'Back';
        back.onclick = () => { isHistoryOpen = false; render(); };
        actions.appendChild(back);
        if (historyItems.length) {
            const clear = document.createElement('button');
            clear.className = 'assistant-history-action danger';
            clear.id = 'assistant-clear-history-btn';
            clear.textContent = 'Clear';
            clear.onclick = clearHistory;
            actions.appendChild(clear);
        }
        header.append(title, actions);
        container.appendChild(header);

        if (!historyItems.length) {
            const empty = document.createElement('div');
            empty.className = 'assistant-placeholder';
            empty.textContent = 'No saved scans yet. Run Text Scan or Vision Scan to build your history.';
            container.appendChild(empty);
            return;
        }

        for (const item of historyItems) {
            const card = document.createElement('button');
            card.className = 'assistant-history-item';
            card.type = 'button';
            let answer = 'Saved result';
            try {
                const parsed = JSON.parse(item.results);
                answer = parsed?.[0]?.answer || parsed?.[0]?.title || answer;
            } catch { /* The server validates saved results; retain a safe fallback. */ }
            const when = new Date(item.created_at);
            const timestamp = Number.isNaN(when.getTime()) ? 'Saved scan' : when.toLocaleString();
            card.innerHTML = `<span class="assistant-history-type">${escapeHtml(item.scan_type || 'scan')}</span><span class="assistant-history-answer">${escapeHtml(answer)}</span><span class="assistant-history-time">${escapeHtml(timestamp)}</span>`;
            card.onclick = () => showHistoryItem(item);
            container.appendChild(card);
        }
    }

    function showHistoryItem(item) {
        try {
            const results = JSON.parse(item.results);
            if (!Array.isArray(results) || !results.length) throw new Error('Saved result is invalid');
            isHistoryOpen = false;
            isCollapsed = false;
            render();
            renderFullResults(document.getElementById('assistant-results'), results, `${item.provider} · history`);
        } catch (error) {
            renderHistoryError('This saved result could not be opened.');
        }
    }

    function detectPracticeType() {
        if (selectedMode !== 'auto') return selectedMode;
        const pageLocation = typeof location !== 'undefined' ? location : window?.location;
        if (window.BrowserAssistantCoding?.getQuestion?.(document)?.type === 'code'
            || (pageLocation && window.BrowserAssistantCoding?.getOnlineIdeQuestion?.(document, pageLocation))) return 'code';
        const hasInputs = document.querySelectorAll('input[type="radio"], input[type="checkbox"]').length > 0;
        const primaryRegion = typeof document.querySelector === 'function'
            ? document.querySelector('main,article,[role="main"],[class*="question"],[class*="problem"]') : null;
        const rawSample = (primaryRegion?.textContent || document.body.textContent || '').substring(0, 4000);
        const upperText = rawSample.toUpperCase();
        const title = document.title.toUpperCase();

        if (title.includes("CODING PRACTICE") || upperText.includes("CODING PRACTICE")) return "code";
        if (upperText.includes("MCQ PRACTICE") || upperText.includes("QUIZ") || title.includes("MCQ")) return "mcq";

        // Detect aptitude/math pages on question pages (not coding problems)
        const aptitudeKeywords = ["APTITUDE", "QUANTITATIVE", "PERCENTAGE", "PROFIT AND LOSS", "PROFIT & LOSS",
            "SIMPLE INTEREST", "COMPOUND INTEREST", "TIME AND WORK", "TIME & WORK", "TIME AND DISTANCE",
            "TIME & DISTANCE", "RATIO AND PROPORTION", "RATIO & PROPORTION", "AVERAGE", "MIXTURE",
            "ALLIGATION", "PROBABILITY", "PERMUTATION", "COMBINATION", "LOGARITHM", "ARITHMETIC",
            "NUMBER SYSTEM", "MENSURATION", "ALGEBRA", "TRIGONOMETRY", "GEOMETRY", "BOATS AND STREAMS",
            "TRAINS", "PIPES AND CISTERN", "AGES", "CLOCK", "CALENDAR", "INTEGRAL", "DERIVATIVE",
            "MATRIX", "DETERMINANT", "EIGENVALUE", "STATISTICS", "VARIANCE", "STANDARD DEVIATION"];
        const isAptitude = aptitudeKeywords.some(kw => upperText.includes(kw) || title.includes(kw));
        if (isAptitude) return "aptitude";

        // Generic MCQ / Code detection
        if (hasInputs) return "mcq";
        if (upperText.includes("MCQ")) return "mcq";
        if (upperText.includes("CODING") || title.includes("CODING")) return "code";
        return "auto";
    }

    function selectTab(tab) {
        selectedTab = tab;
        isHistoryOpen = false;
        if (tab !== 'qa') selectedMode = tab;
        render();
    }

    function bindTabKeyboardNavigation() {
        const tabs = [...root.querySelectorAll<HTMLElement>('[role="tab"]')];
        tabs.forEach((tab, index) => {
            tab.addEventListener('keydown', (event) => {
                let nextIndex = null;
                if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
                if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
                if (event.key === 'Home') nextIndex = 0;
                if (event.key === 'End') nextIndex = tabs.length - 1;
                if (nextIndex === null) return;
                event.preventDefault();
                tabs[nextIndex].click();
                requestAnimationFrame(() => root.querySelectorAll<HTMLElement>('[role="tab"]')[nextIndex]?.focus());
            });
        });
    }

    function scanPanelMarkup() {
        const safePrompt = escapeHtml(capturePromptText);
        return `
            <section class="assistant-scan-panel" id="assistant-scan-panel" role="tabpanel" aria-labelledby="mode-${selectedTab === 'aptitude' ? 'apt' : selectedTab}">
                <div class="assistant-btn-row">
                    <button class="assistant-btn" id="assistant-scan-btn">⚡ Scan (Text)</button>
                    <button class="assistant-btn secondary" id="assistant-vision-btn">⌁ Scan (Vision)</button>
                </div>
                <div class="assistant-capture-bar">
                    <input class="assistant-capture-input" id="assistant-capture-prompt" type="text" maxlength="400"
                           placeholder="Snip prompt (optional)…" value="${safePrompt}"
                           aria-label="Optional prompt for screen snip">
                    <select class="assistant-capture-lang" id="assistant-capture-lang" aria-label="Target language for snip">
                        <option value="" ${captureLanguage === '' ? 'selected' : ''}>Auto</option>
                        <option value="python" ${captureLanguage === 'python' ? 'selected' : ''}>Python</option>
                        <option value="cpp" ${captureLanguage === 'cpp' ? 'selected' : ''}>C++</option>
                        <option value="java" ${captureLanguage === 'java' ? 'selected' : ''}>Java</option>
                        <option value="javascript" ${captureLanguage === 'javascript' ? 'selected' : ''}>JS</option>
                        <option value="c" ${captureLanguage === 'c' ? 'selected' : ''}>C</option>
                        <option value="csharp" ${captureLanguage === 'csharp' ? 'selected' : ''}>C#</option>
                        <option value="go" ${captureLanguage === 'go' ? 'selected' : ''}>Go</option>
                        <option value="rust" ${captureLanguage === 'rust' ? 'selected' : ''}>Rust</option>
                        <option value="sql" ${captureLanguage === 'sql' ? 'selected' : ''}>SQL</option>
                    </select>
                    <button class="assistant-btn secondary assistant-capture-btn" id="assistant-capture-btn"
                            type="button" title="Select a screen region to solve or explain (Alt+Shift+C)">✂ Snip</button>
                </div>
                <div class="assistant-body" id="assistant-results">
                    <div class="assistant-placeholder">No results yet.<br><small>Press <kbd>\`</kbd> to open, <kbd>⌥⇧C</kbd> to snip, or <kbd>⌃⇧H</kbd> to panic-hide.</small></div>
                </div>
            </section>
        `;
    }

    function qaControlMarkup() {
        return `
            <section class="assistant-qa-panel" id="assistant-qa-panel" role="tabpanel" aria-labelledby="mode-qa">
                <div class="assistant-qa-heading">
                    <div>
                        <p class="assistant-eyebrow">AUTHORIZED AUTOMATION</p>
                        <h4>QA Control</h4>
                    </div>
                    <span class="assistant-qa-state" id="assistant-automation-state" aria-live="polite">${automation.state}</span>
                </div>
                <div class="assistant-automation-status" id="assistant-automation-status" aria-live="polite"></div>
                <div class="assistant-automation-status" id="assistant-backend-build" hidden></div>
                <dl class="assistant-qa-details">
                    <div class="assistant-qa-wide"><dt>Current page</dt><dd id="assistant-automation-page">—</dd></div>
                    <div><dt>Completed</dt><dd id="assistant-automation-completed">0</dd></div>
                    <div><dt>Progress</dt><dd id="assistant-automation-progress">0 / —</dd></div>
                    <div class="assistant-qa-wide"><dt>Current question</dt><dd id="assistant-automation-question">—</dd></div>
                </dl>
                <div class="assistant-qa-latest" id="assistant-journal-list-clock" hidden></div>
                <div class="assistant-qa-latest" id="assistant-automation-latest" aria-live="polite"></div>
                <div id="assistant-journal-slot"></div>
                <div class="assistant-capture-bar" style="margin-top:8px;">
                    <label for="assistant-automation-speed" style="font-size:12px;font-weight:600;align-self:center;">Speed</label>
                    <select class="assistant-capture-lang" id="assistant-automation-speed" aria-label="Automation completion speed">
                        <option value="human" ${automationSpeed === 'human' ? 'selected' : ''}>Human (~55 WPM)</option>
                        <option value="present" ${automationSpeed === 'present' ? 'selected' : ''}>Present (Fast)</option>
                        <option value="instant" ${automationSpeed === 'instant' ? 'selected' : ''}>Instant</option>
                    </select>
                </div>
                <div class="assistant-automation-actions assistant-qa-actions">
                    <button class="assistant-auto-btn start" id="assistant-auto-start-btn" aria-keyshortcuts="Alt+A Alt+Shift+A" title="Start automation (Alt + A)">▶ Start automation</button>
                    <button class="assistant-auto-btn" id="assistant-auto-pause-btn" aria-keyshortcuts="Alt+A Alt+Shift+A" title="Pause or resume (Alt + A)" disabled>Pause</button>
                    <button class="assistant-auto-btn stop" id="assistant-auto-stop-btn" disabled>■ Stop</button>
                </div>
                <div class="assistant-automation-actions assistant-qa-actions">
                    <button class="assistant-auto-btn" id="assistant-single-solve-btn" aria-keyshortcuts="Shift+4" title="Answer only the question on this screen and submit it (Shift + 4)">✓ Solve this question</button>
                    <button class="assistant-auto-btn" id="assistant-select-answer-btn" aria-keyshortcuts="Shift+3" title="Select the correct answer without submitting (Shift + 3)">✓ Select answer only</button>
                </div>
                <p class="assistant-automation-status">Alt + A: Start / Pause / Resume · Shift + 4: answer and submit · Shift + 3: select without submitting</p>
                <details class="assistant-qa-guide">
                    <summary>How to start &amp; where it completes</summary>
                    <ul>
                        <li><strong>MCQ / Quiz (Alt + A):</strong> Start on <em>Start Practice</em> or any question → solves via <em>Next</em>, opens the next <em>MCQ Practice</em> / <em>Proceed</em> if present, or submits final quiz.</li>
                        <li><strong>Course Coding Practice (Alt + A):</strong> Start on the practice list (<em>TESTCASES PASSED</em>) or inside any question with <em>← Coding Practice | ...</em> → solves all unsolved rows and stops when the practice completes.</li>
                        <li><strong>Question Bank (/problems-set, Alt + A):</strong> Start on page 1 with <em>Not Attempted</em> &amp; <em>In Progress</em> shown → runs across numbered pages until the end. (Standalone <em>/question/...</em> solves only that question.)</li>
                        <li><strong>Single question (Shift + 4 / Shift + 3):</strong> Answers only the screen shown (<em>Shift + 4</em> submits; <em>Shift + 3</em> selects only).</li>
                    </ul>
                </details>
                <button class="assistant-auto-btn" id="assistant-export-question-btn">Export question details</button>
            </section>
        `;
    }
    function buildQuestionDiagnostic(doc) {
        const text = node => (node.textContent || '').replace(/\s+/g, ' ').trim();
        const prompts = [...doc.querySelectorAll('p,h1,h2,h3,h4,div,span')].filter(node =>
            !node.closest('#assistant-root') && /rearrange|drag and drop to order/i.test(text(node))
            && ![...node.children].some(child => /rearrange|drag and drop to order/i.test(text(child))));
        for (const prompt of prompts) {
            for (let region = prompt.parentElement; region && region !== doc.body; region = region.parentElement) {
                if (!/submit/i.test(text(region)) || region.querySelector('#assistant-root')) continue;
                const clone = region.cloneNode(true);
                clone.querySelectorAll('script,style,iframe,img,video,canvas,#assistant-root').forEach(node => node.remove());
                for (const node of [clone, ...clone.querySelectorAll('*')]) {
                    for (const attribute of [...node.attributes]) {
                        if (!/^(class|id|role|tabindex|draggable|type|disabled|aria-[\w-]+|data-(rbd|rfd|dnd|sortable)[\w-]*)$/.test(attribute.name)) node.removeAttribute(attribute.name);
                    }
                    if (node.matches('input,textarea')) { node.removeAttribute('value'); node.textContent = ''; }
                }
                return clone.outerHTML;
            }
        }
        return null;
    }

    function exportQuestionDiagnostic() {
        const html = buildQuestionDiagnostic(document);
        if (!html) { automation.error = 'Open the drag-and-drop question before exporting details.'; updateAutomationUI(); return; }
        const url = URL.createObjectURL(new Blob([html], { type: 'text/plain' }));
        const link = document.createElement('a');
        link.href = url; link.download = 'question-controls.txt'; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function pushOverlayState(extra: { results?: unknown[]; provider?: string; error?: string } = {}) {
        const pageEl = document.getElementById('assistant-automation-page');
        const qEl = document.getElementById('assistant-automation-question');
        const latestEl = document.getElementById('assistant-automation-latest');
        return apiRequest('/overlay/state', 'POST', {
            ...extra,
            qa: {
                state: automation.state,
                completed: automation.completed,
                page: pageEl?.textContent || location.hostname || '—',
                question: qEl?.textContent || '—',
                latest: latestEl?.textContent || '',
                error: automation.error || '',
            },
        }).catch(() => undefined);
    }

    chrome?.runtime?.onMessage?.addListener?.((request, sender, sendResponse) => {
        if (sender?.id !== chrome.runtime.id || request?.action !== 'overlay:command') return false;
        const cmd = request.command;
        const mode = request.mode;
        if (['auto', 'mcq', 'aptitude', 'code'].includes(mode)) {
            selectedMode = mode;
            selectedTab = mode;
        }
        const lang = typeof request.language === 'string' && request.language ? request.language : null;
        if (cmd === 'scan_text') void scanPage();
        else if (cmd === 'scan_vision') void visionScan(false, lang);
        else if (cmd === 'qa_start') void startPracticeAutomation();
        else if (cmd === 'qa_pause') pauseOrResumeAutomation();
        else if (cmd === 'qa_stop') stopAutomation();
        else if (cmd === 'qa_solve') startSingleQuestionAutomation();
        else if (cmd === 'qa_select') startSelectAnswerAutomation();
        else if (cmd === 'qa_speed' && ['human', 'present', 'instant'].includes(request.speed)) {
            automationSpeed = request.speed;
            chrome?.storage?.local?.set?.({ assistantAutomationSpeed: automationSpeed });
        }
        void pushOverlayState();
        sendResponse?.({ ok: true });
        return false;
    });

    // ── Render ────────────────────────────────────────────────────────────────
    function render() {
        if (disposed) return;
        if (isPanicHidden || isHidden) root.style.display = 'none';
        window.BrowserAssistantJournal?.detach();
        scheduleSurfaceTones();
        if (isCollapsed) {
            const content = lastResultSummary || "";
            // Escape for safe attribute injection (B7)
            const safeContent = content.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
            root.innerHTML = `
                <button class="assistant-tab collapsed ${content ? 'has-answer' : ''}" id="assistant-trigger" type="button" aria-label="Open Browser Assistant" title="Browser Assistant v${extensionVersion}" data-content="${safeContent}">
                    <span class="assistant-mark" aria-hidden="true">BA</span>
                    ${isMinimalMode ? '<div class="assistant-mode-indicator">MIN</div>' : ''}
                </button>
            `;
            document.getElementById('assistant-trigger').onclick = () => {
                lastResultSummary = "";
                openPanel();
            };
        } else {
            const statusDot = serverOnline === false
                ? '<span class="status-dot offline" title="Server offline"></span>'
                : serverOnline === true
                    ? '<span class="status-dot online" title="Server online"></span>'
                    : '<span class="status-dot unknown" title="Checking server…"></span>';

            root.innerHTML = `
                <div class="assistant-tab" id="assistant-panel">
                    <div class="assistant-header">
                        <div class="assistant-title-row">
                            ${isStealthMode ? '' : '<span class="assistant-mark" aria-hidden="true">BA</span>'}
                            <h3 class="assistant-title">${isStealthMode ? 'Notes' : `Browser Assistant <span class="assistant-build">v${extensionVersion}</span>`}</h3>
                            ${statusDot}
                        </div>
                        <div class="assistant-header-actions">
                            <button class="assistant-icon-btn ${isStealthMode ? 'active' : ''}" id="assistant-stealth-btn" type="button" aria-pressed="${isStealthMode}" aria-label="Toggle Stealth Mode" title="Stealth Mode (Alt+Shift+H) — translucent UI; use Separate Window when sharing a tab">
                                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24M1 1l22 22"/></svg>
                            </button>
                            <button class="assistant-icon-btn" id="assistant-history-btn" type="button" aria-label="Open Scan History" title="Scan History">
                                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7M3 4v5h5M12 7v5l3.5 2"/></svg>
                            </button>
                            <button class="assistant-close" id="assistant-close-btn" type="button" aria-label="Close Browser Assistant" title="Close">&times;</button>
                        </div>
                    </div>
                    <div class="assistant-content">
                        <div class="assistant-mode-switcher" role="tablist" aria-label="Browser Assistant modes">
                            <button class="mode-btn ${selectedTab === 'auto' ? 'active' : ''}" id="mode-auto" type="button" role="tab" aria-selected="${selectedTab === 'auto'}" aria-controls="assistant-scan-panel" tabindex="${selectedTab === 'auto' ? '0' : '-1'}">AUTO</button>
                            <button class="mode-btn ${selectedTab === 'mcq' ? 'active' : ''}" id="mode-mcq" type="button" role="tab" aria-selected="${selectedTab === 'mcq'}" aria-controls="assistant-scan-panel" tabindex="${selectedTab === 'mcq' ? '0' : '-1'}">MCQ</button>
                            <button class="mode-btn ${selectedTab === 'aptitude' ? 'active' : ''}" id="mode-apt" type="button" role="tab" aria-selected="${selectedTab === 'aptitude'}" aria-controls="assistant-scan-panel" tabindex="${selectedTab === 'aptitude' ? '0' : '-1'}">MATH</button>
                            <button class="mode-btn ${selectedTab === 'code' ? 'active' : ''}" id="mode-code" type="button" role="tab" aria-selected="${selectedTab === 'code'}" aria-controls="assistant-scan-panel" tabindex="${selectedTab === 'code' ? '0' : '-1'}">CODE</button>
                            <button class="mode-btn qa-tab ${selectedTab === 'qa' ? 'active' : ''}" id="mode-qa" type="button" role="tab" aria-label="QA Control" aria-selected="${selectedTab === 'qa'}" aria-controls="assistant-qa-panel" tabindex="${selectedTab === 'qa' ? '0' : '-1'}">QA CONTROL</button>
                        </div>
                        ${isHistoryOpen
                            ? '<div class="assistant-body" id="assistant-results" aria-live="polite"></div>'
                            : selectedTab === 'qa' ? qaControlMarkup() : scanPanelMarkup()}
                    </div>
                    <div class="assistant-footer-bar">
                        <button class="assistant-footer-btn" id="assistant-restart-server-btn" type="button" title="Restart local Python server">↻ Restart Server</button>
                        <button class="assistant-footer-btn" id="assistant-stop-server-btn" type="button" title="Stop local Python server">■ Stop Server</button>
                    </div>
                </div>
            `;

            document.getElementById('assistant-close-btn').onclick = closePanel;
            document.getElementById('mode-auto').onclick = () => selectTab('auto');
            document.getElementById('mode-mcq').onclick  = () => selectTab('mcq');
            document.getElementById('mode-apt').onclick  = () => selectTab('aptitude');
            document.getElementById('mode-code').onclick = () => selectTab('code');
            document.getElementById('mode-qa').onclick = () => selectTab('qa');
            bindTabKeyboardNavigation();
            document.getElementById('assistant-history-btn').onclick = openHistory;
            document.getElementById('assistant-stealth-btn').onclick = toggleStealthMode;
            document.getElementById('assistant-restart-server-btn')?.addEventListener('click', () => {
                const btn = document.getElementById('assistant-restart-server-btn') as HTMLButtonElement | null;
                if (btn) btn.disabled = true;
                void apiRequest('/server/restart', 'POST', {}).then(res => {
                    if (!res.ok) showError('Could not restart server.');
                    else setTimeout(() => { void apiRequest('/health', 'GET').then(h => { serverOnline = h.ok; render(); }); }, 2500);
                }).finally(() => { setTimeout(() => { if (btn) btn.disabled = false; }, 2500); });
            });
            document.getElementById('assistant-stop-server-btn')?.addEventListener('click', () => {
                void apiRequest('/server/stop', 'POST', {}).then(() => {
                    serverOnline = false;
                    render();
                });
            });
            document.getElementById('assistant-scan-btn')?.addEventListener('click', scanPage);
            document.getElementById('assistant-vision-btn')?.addEventListener('click', () => { void visionScan(); });
            document.getElementById('assistant-capture-btn')?.addEventListener('click', () => { void solveScreenCapture(); });
            const captureLang = document.getElementById('assistant-capture-lang') as HTMLSelectElement | null;
            if (captureLang) {
                captureLang.onchange = () => { captureLanguage = captureLang.value; };
            }
            const captureInput = document.getElementById('assistant-capture-prompt') as HTMLInputElement | null;
            if (captureInput) {
                captureInput.oninput = () => { capturePromptText = captureInput.value; };
                captureInput.onkeydown = (event) => {
                    if (event.key === 'Enter') {
                        event.preventDefault();
                        void solveScreenCapture();
                    }
                };
            }
            document.getElementById('assistant-auto-start-btn')?.addEventListener('click', () => void startPracticeAutomation());
            document.getElementById('assistant-single-solve-btn')?.addEventListener('click', startSingleQuestionAutomation);
            document.getElementById('assistant-select-answer-btn')?.addEventListener('click', startSelectAnswerAutomation);
            document.getElementById('assistant-export-question-btn')?.addEventListener('click', exportQuestionDiagnostic);
            const speedSelect = document.getElementById('assistant-automation-speed') as HTMLSelectElement | null;
            if (speedSelect) {
                speedSelect.onchange = () => {
                    const val = speedSelect.value;
                    if (val === 'human' || val === 'present' || val === 'instant') {
                        automationSpeed = val;
                        chrome?.storage?.local?.set?.({ assistantAutomationSpeed: val });
                        void pushOverlayState();
                    }
                };
            }
            document.getElementById('assistant-auto-pause-btn')?.addEventListener('click', pauseOrResumeAutomation);
            document.getElementById('assistant-auto-stop-btn')?.addEventListener('click', () => stopAutomation());
            updateAutomationUI();

            // Disable scan buttons while a scan is in progress (B3: prevent double-click)
            if (isScanning) {
                const textScan = document.getElementById('assistant-scan-btn') as HTMLButtonElement;
                const visionScanButton = document.getElementById('assistant-vision-btn') as HTMLButtonElement;
                const captureButton = document.getElementById('assistant-capture-btn') as HTMLButtonElement;
                if (textScan) textScan.disabled = true;
                if (visionScanButton) visionScanButton.disabled = true;
                if (captureButton) captureButton.disabled = true;
            }
        }
    }

    // ── Display results ───────────────────────────────────────────────────────
    function displayResults(results, provider) {
        void pushOverlayState({ results: Array.isArray(results) ? results : [], provider: provider || '', error: '' });
        isHistoryOpen = false;
        // A scan may be launched with a keyboard shortcut while QA Control is
        // visible. Show that result in the active scan surface without touching
        // the separate automation state.
        if (selectedTab === 'qa') selectedTab = selectedMode;
        if (results && results.length > 0) {
            const scanType = provider?.includes('vision') ? 'vision' : 'text';
            void saveScanHistory(results, provider, scanType);
        }
        // Minimal mode: show answer letter on the badge
        if (isMinimalMode) {
            if (results && results.length > 0) {
                const first = results[0];
                if (first.type === 'mcq') {
                    const match = (first.answer || "").match(/^Option\s*([A-E])/i)
                        || (first.answer || "").match(/\(([A-E])\)/i)
                        || (first.answer || "").match(/^([A-E])[:\s.-]/i)
                        || (first.answer || "").match(/\b([A-E])\b/i);
                    lastResultSummary = match ? match[1].toUpperCase() : "Ans";
                } else {
                    lastResultSummary = "OK";
                }
            } else {
                lastResultSummary = "None";
            }
            render();
            return;
        }

        if (results && results.length > 0) {
            isCollapsed = false;
            render();
            const container = document.getElementById('assistant-results');
            if (container) renderFullResults(container, results, provider);
        } else {
            const container = document.getElementById('assistant-results');
            if (container) container.innerHTML = '<div class="assistant-placeholder">No results found.</div>';
        }
    }

    function renderFullResults(container, results, provider) {
        // Show provider with verified badge if applicable
        provider = provider || "unknown";
        const isVerified = provider.includes('[verified]');
        const safeProvider = escapeHtml(provider.toUpperCase());
        const providerBadge = isVerified
            ? `<div class="assistant-provider-badge verified">✅ via ${safeProvider}</div>`
            : `<div class="assistant-provider-badge">via ${safeProvider}</div>`;
        container.innerHTML = providerBadge;

        results.forEach((res, index) => {
            if (res.type === 'code') {
                const codeContent = res.code || res.answer || "";
                if (!codeContent) return;
                const language = (res.language || 'text').toLowerCase().replace(/[^a-z0-9-]/g, '');
                const codeBox = document.createElement('div');
                codeBox.className = 'assistant-code-container';
                const approach = res.approach
                    ? `<div class="assistant-code-approach">${escapeHtml(res.approach)}</div>`
                    : '';
                const complexity = [res.time_complexity, res.space_complexity]
                    .filter(Boolean)
                    .map(escapeHtml)
                    .join(' · ');
                const complexityHtml = complexity
                    ? `<div class="assistant-code-complexity">${complexity}</div>`
                    : '';
                codeBox.innerHTML = `
                    <div class="assistant-code-header">
                        <span>${escapeHtml(res.title || 'Solution')} — Language: ${escapeHtml(formatLanguageName(res.language))}</span>
                        <button class="assistant-copy-btn" id="copy-btn-${index}">Copy</button>
                    </div>
                    ${approach}${complexityHtml}
                    <pre class="assistant-code-block"><code class="language-${language}">${escapeHtml(codeContent)}</code></pre>
                `;
                container.appendChild(codeBox);
                document.getElementById(`copy-btn-${index}`).onclick = () => copyToClipboard(codeContent, `copy-btn-${index}`);
            } else {
                const item = document.createElement('div');
                item.className = 'assistant-answer';

                // Show reasoning if available (collapsible)
                const reasoningHtml = res.reasoning
                    ? `<details class="assistant-reasoning">
                         <summary>Show reasoning</summary>
                         <div class="assistant-reasoning-text">${escapeHtml(res.reasoning)}</div>
                       </details>`
                    : '';

                item.innerHTML = `
                    <div class="assistant-question-text">${escapeHtml(res.question || 'Question')}</div>
                    <div class="assistant-answer-text">${escapeHtml(res.answer || 'No answer found')}</div>
                    ${reasoningHtml}
                `;
                container.appendChild(item);
            }
        });
    }

    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    function formatLanguageName(language) {
        const names = {
            python: 'Python',
            cpp: 'C++',
            java: 'Java',
            javascript: 'JavaScript',
            c: 'C',
            csharp: 'C#',
            go: 'Go',
            rust: 'Rust',
            kotlin: 'Kotlin',
            php: 'PHP',
            sql: 'SQL'
        };
        const key = (language || '').toLowerCase();
        return names[key] || language || 'code';
    }

    async function copyToClipboard(text, btnId) {
        try {
            await navigator.clipboard.writeText(text);
            const btn = document.getElementById(btnId);
            if (!btn) return; // Button may have been destroyed by re-render
            btn.innerText = 'Copied!';
            btn.classList.add('copied');
            setTimeout(() => {
                const b = document.getElementById(btnId);
                if (b) { b.innerText = 'Copy'; b.classList.remove('copied'); }
            }, 2000);
        } catch (err) {
            console.error('Clipboard error:', err);
        }
    }

    async function resumeAuthorizedQaAfterNavigation() {
        let resume;
        try {
            resume = JSON.parse(sessionStorage.getItem(AUTO_RESUME_KEY) || 'null');
            sessionStorage.removeItem(AUTO_RESUME_KEY);
        } catch { return; }
        const context = getAutomationContext();
        const isFresh = Number.isFinite(resume?.createdAt) && Date.now() - resume.createdAt < 120000;
        if (!isFresh || resume.targetId !== context.target?.id || context.mode !== 'FULL') return;
        if (resume.stage === 'instructor' && (resume.targetId !== 'ccbp-learning-practice'
            || (location.href !== resume.fromUrl && !isClassQuizRoute(location.pathname)))) return;
        if (!directRun) { isCollapsed = false; render(); }
        const adapter = getAutomationAdapter(context);
        if (!adapter) return;

        if (resume.stage === 'course') {
            const nextPractice = await waitForCourseAction(() => adapter.getNextCoursePractice?.(document, resume.currentTitle));
            if (!nextPractice) { automation.state = 'PAUSED'; automation.error = 'Next MCQ practice was not found.'; updateAutomationUI(); return; }
            automation.state = 'OPENING_NEXT_PRACTICE'; updateAutomationUI();
            saveCourseResume('start', context);
            nextPractice.scrollIntoView({ block: 'center', behavior: 'smooth' });
            setTimeout(() => nextPractice.click(), 250);
            setTimeout(() => { void resumeAuthorizedQaAfterNavigation(); }, 900);
            return;
        }

        if (resume.stage === 'start') {
            const startPractice = await waitForCourseAction(() => adapter.getStartPractice?.(document));
            if (!startPractice) { automation.state = 'PAUSED'; automation.error = 'Start Practice button was not found.'; updateAutomationUI(); return; }
            automation.state = 'STARTING_PRACTICE'; updateAutomationUI();
            saveCourseResume('solve', context);
            startPractice.click();
            setTimeout(() => { void resumeAuthorizedQaAfterNavigation(); }, 900);
            return;
        }

        if (resume.stage === 'solve') {
            const ready = await waitForCourseAction(() => getAuthorizedQuestion(context)
                || (context.target.id === 'ccbp-learning-practice' && adapter.isWaitingForInstructor?.(document)));
            if (!ready) { automation.state = 'PAUSED'; automation.error = 'New MCQ question did not load.'; updateAutomationUI(); return; }
        }
        void startPracticeAutomation();
    }

    let reopenedAfterUpdate = false;
    try {
        const reopen = sessionStorage.getItem('browserAssistantReopenAfterUpdate');
        reopenedAfterUpdate = reopen !== null;
        sessionStorage.removeItem('browserAssistantReopenAfterUpdate');
        if (reopen === 'true') {isHidden=false;isCollapsed=false;selectedTab='qa';root.style.display='block';automation.state='UPDATED';}
        else if (reopen && reopen !== 'false') {
            const state = JSON.parse(reopen);
            isCollapsed = state.isCollapsed !== false;
            isHidden = state.isHidden !== false;
            if (['auto','mcq','aptitude','code','qa'].includes(state.selectedTab)) selectedTab = state.selectedTab;
            if (['auto','mcq','aptitude','code'].includes(state.selectedMode)) selectedMode = state.selectedMode;
            root.style.display = isHidden ? 'none' : 'block';
            automation.state = 'UPDATED';
        }
    } catch {}
    if (isHidden) root.style.display = 'none';
    chrome?.storage?.local?.get?.(['assistantStealthMode', 'assistantGlobalHide', 'assistantAutomationSpeed'], (stored) => {
        const savedSpeed = stored?.assistantAutomationSpeed;
        if (savedSpeed === 'human' || savedSpeed === 'present' || savedSpeed === 'instant') {
            automationSpeed = savedSpeed;
        }
        if (stored && typeof stored.assistantStealthMode === 'boolean') {
            isStealthMode = stored.assistantStealthMode;
            applyStealthClass();
            if (!isHidden && !stored.assistantGlobalHide) render();
        }
        if (stored && stored.assistantGlobalHide === true) {
            applyPanicHide(true);
        }
    });
    chrome?.storage?.local?.onChanged?.addListener?.((changes) => {
        if (changes.assistantGlobalHide && typeof changes.assistantGlobalHide.newValue === 'boolean') {
            applyPanicHide(changes.assistantGlobalHide.newValue);
        }
        if (changes.assistantStealthMode && typeof changes.assistantStealthMode.newValue === 'boolean') {
            isStealthMode = changes.assistantStealthMode.newValue;
            applyStealthClass();
            if (!isHidden && !isPanicHidden) render();
        }
    });
    render();
    void syncDetachedPanel();
    requestWorkspaceUpdate();
    function hasDirectRunContinuation() {
        try {
            return [AUTO_RESUME_KEY, CODING_BATCH_KEY, 'assistantPendingJournal'].some(key => sessionStorage.getItem(key));
        } catch { return false; }
    }
    if (directRun && !hasDirectRunContinuation()) finishDirectRun('Stopped');
    window.addEventListener('pagehide', () => {
        if (automation.running && !automation.paused && automation.state === 'WAITING_FOR_INSTRUCTOR'
            && automation.targetId === 'ccbp-learning-practice') {
            saveCourseResume('instructor', getAutomationContext(), {fromUrl: location.href});
        }
        if (!hasDirectRunContinuation()) finishDirectRun('Stopped');
    }, {signal:lifecycle.signal});
    if (!reopenedAfterUpdate) void resumeCodingBatch().then(resumed => {
        if (!resumed) return resumeAuthorizedQaAfterNavigation();
    });
})();
