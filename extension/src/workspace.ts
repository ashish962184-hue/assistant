(() => {
    const get = <T extends HTMLElement = HTMLElement>(id: string) => {
        const el = document.getElementById('workspace-' + id);
        if (!el) throw new Error('Missing workspace control: ' + id);
        return el as T;
    };
    const question = get<HTMLTextAreaElement>('question');
    const cloud = get<HTMLInputElement>('cloud');
    const ask = get<HTMLButtonElement>('ask');
    const discard = get<HTMLButtonElement>('discard');
    const answer = get('answer');
    const answerStatus = get('answer-status');
    const copy = get<HTMLButtonElement>('copy');
    const theme = get<HTMLButtonElement>('theme');
    const mode = get('mode');
    const setTheme = (glass: boolean) => {
        document.body.classList.toggle('glass', glass);
        theme.setAttribute('aria-pressed', String(glass));
        theme.textContent = glass ? 'Normal appearance' : 'Glass appearance';
        mode.textContent = (glass ? 'Glass appearance' : 'Normal appearance') + ' • Assistant visible';
    };
    theme.addEventListener('click', () => setTheme(!document.body.classList.contains('glass')));
    document.addEventListener('keydown', event => {
        if (!event.repeat && !event.isComposing && event.altKey && event.shiftKey && !event.ctrlKey
            && !event.metaKey && event.code === 'KeyG') {
            event.preventDefault();
            setTheme(!document.body.classList.contains('glass'));
        }
    });
    let askRevision = 0;
    let requestActive = false;
    ask.addEventListener('click', async () => {
        if (requestActive) return;
        const text = question.value.trim();
        if (!text) { answerStatus.textContent = 'Enter a question first.'; question.focus(); return; }
        const revision = ++askRevision;
        requestActive = true;
        ask.disabled = true;
        discard.disabled = false;
        copy.disabled = true;
        answer.textContent = '';
        answerStatus.textContent = 'Waiting for ' + (cloud.checked ? 'configured providers' : 'local Ollama') + '…';
        try {
            const result = await chrome.runtime.sendMessage({
                action: 'apiRequest', path: '/ask', method: 'POST', body: {question: text, allow_cloud: cloud.checked}
            });
            if (revision !== askRevision) return;
            if (!result?.ok || typeof result?.data?.answer !== 'string') {
                const detail = result?.data?.detail;
                const base = typeof detail === 'string' ? detail : detail?.message || result?.error || 'Answer unavailable.';
                const tried = Array.isArray(detail?.attempted_providers) && detail.attempted_providers.length
                    ? ` (Tried: ${detail.attempted_providers.join(', ')})`
                    : '';
                throw new Error(base + tried);
            }
            answer.textContent = result.data.answer;
            answerStatus.textContent = 'Provider: ' + String(result.data.provider || 'unknown') + ' • Not independently verified.';
            copy.disabled = false;
        } catch (error) {
            if (revision === askRevision) answerStatus.textContent = error instanceof Error ? error.message : 'Answer unavailable.';
        } finally {
            requestActive = false;
            ask.disabled = false;
            discard.disabled = true;
        }
    });
    discard.addEventListener('click', () => {
        ++askRevision;
        discard.disabled = true;
        answerStatus.textContent = 'Response discarded. The provider request may still finish; no second request will start until then.';
    });
    copy.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(answer.textContent || ''); answerStatus.textContent = 'Answer copied.'; }
        catch { answerStatus.textContent = 'Copy failed; select the answer text manually.'; }
    });
    const source = get<HTMLTextAreaElement>('source');
    const output = get<HTMLTextAreaElement>('output');
    const speed = get<HTMLInputElement>('speed');
    const rate = get('rate');
    const start = get<HTMLButtonElement>('start');
    const pause = get<HTMLButtonElement>('pause');
    const stop = get<HTMLButtonElement>('stop');
    const progress = get<HTMLProgressElement>('progress');
    const status = get('preview-status');
    let timer: number | undefined;
    let chars: string[] = [];
    let offset = 0;
    let state: 'idle'|'running'|'paused' = 'idle';
    const wpm = () => Math.max(10, Math.min(60, Number(speed.value) || 36));
    const updateRate = () => { rate.textContent = wpm() + ' WPM'; };
    updateRate();
    speed.addEventListener('input', updateRate);
    const clear = () => { if (timer !== undefined) window.clearTimeout(timer); timer = undefined; };
    const describe = (message: string) => {
        status.textContent = message + (chars.length ? ' ' + offset + '/' + chars.length + ' characters.' : '');
        progress.max = Math.max(1, chars.length); progress.value = offset;
        pause.disabled = state === 'idle'; stop.disabled = state === 'idle';
        start.disabled = state !== 'idle'; source.readOnly = state !== 'idle';
        pause.textContent = state === 'paused' ? 'Resume' : 'Pause';
    };
    const pausePreview = () => {
        if (state !== 'running') return;
        state = 'paused';
        clear();
        describe('Preview paused.');
    };
    const schedule = () => {
        clear();
        if (state !== 'running') return;
        timer = window.setTimeout(() => {
            if (state !== 'running') return;
            output.value += chars[offset++];
            output.scrollTop = output.scrollHeight;
            if (offset >= chars.length) { state = 'idle'; describe('Preview complete.'); return; }
            describe('Preview running.');
            schedule();
        }, 12000 / wpm());
    };
    start.addEventListener('click', () => {
        if (state !== 'idle') return;
        chars = Array.from(source.value.slice(0,20000));
        if (!chars.length) { describe('Paste a snippet first.'); source.focus(); return; }
        offset = 0; output.value = ''; state = 'running'; describe('Preview running.'); schedule();
    });
    pause.addEventListener('click', () => {
        if (state === 'running') { pausePreview(); }
        else if (state === 'paused') { state = 'running'; describe('Preview running.'); schedule(); }
    });
    stop.addEventListener('click', () => { clear(); state = 'idle'; describe('Preview stopped.'); });
    // The compact popup uses the same controller as the optional full page.
    // Pause playback when the preview panel is hidden or closed so it cannot run unseen.
    const askView = document.getElementById('workspace-view-ask');
    const codeView = document.getElementById('workspace-view-code');
    const askPane = document.getElementById('workspace-pane-ask');
    const codePane = document.getElementById('workspace-pane-code');
    if (askView && codeView && askPane && codePane) {
        const selectView = (code: boolean) => {
            if (!code) pausePreview();
            askPane.hidden = code; codePane.hidden = !code;
            askView.setAttribute('aria-pressed', String(!code));
            codeView.setAttribute('aria-pressed', String(code));
        };
        askView.addEventListener('click', () => selectView(false));
        codeView.addEventListener('click', () => selectView(true));
        selectView(false);
    }
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) pausePreview();
    });
    window.addEventListener('pagehide', pausePreview);
})();