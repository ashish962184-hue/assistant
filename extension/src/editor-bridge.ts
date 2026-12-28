// Serialized by chrome.scripting into the page's MAIN world to access editor APIs.
function browserAssistantEditor(operation: string, selector: string, expected: string, value: string) {
    try {
        if (operation === 'readProject' || operation === 'writeProject') {
            const files = { html: '#htmlEditor', css: '#cssEditor', javascript: '#javascriptEditor' };
            const editors: Record<string, AssistantAceEditor> = {};
            for (const [name, id] of Object.entries(files)) {
                const matches = [...document.querySelectorAll<AssistantEditorElement>(id)];
                if (matches.length !== 1 || !matches[0].matches('.ace_editor') || matches[0].closest('#assistant-root')) throw new Error('Web project editor missing: ' + name);
                const editor = matches[0].env?.editor;
                if (!editor || editor.getReadOnly()) throw new Error('Web project editor is unavailable or read-only: ' + name);
                editors[name] = editor;
            }
            const readFiles = () => Object.fromEntries(Object.entries(editors).map(([name, editor]) => [name, editor.getValue()]));
            const before = readFiles();
            if (operation === 'writeProject') {
                const previous = JSON.parse(expected);
                const replacement = JSON.parse(value);
                for (const name of Object.keys(files)) {
                    if (typeof replacement[name] !== 'string' || previous[name] !== before[name]) throw new Error('A project file changed while generating code: ' + name);
                }
                try {
                    for (const name of Object.keys(files)) editors[name].setValue(replacement[name], -1);
                    for (const name of Object.keys(files)) if (editors[name].getValue() !== replacement[name]) throw new Error('Project write verification failed: ' + name);
                } catch (error) {
                    for (const name of Object.keys(files)) editors[name].setValue(before[name], -1);
                    throw error;
                }
            }
            return { ok: true, value: JSON.stringify(readFiles()) };
        }
        const nodes = [...document.querySelectorAll<AssistantEditorElement>(selector)].filter(node => node.getClientRects().length > 0 && !node.closest('#assistant-root'));
        if (nodes.length !== 1) throw new Error('Expected one visible code editor.');
        const node = nodes[0];
        let read, write;
        if (node.matches('.monaco-editor')) {
            const editors = window.monaco?.editor?.getEditors?.() || [];
            const editor = editors.find(item => item.getDomNode() === node);
            if (!editor || editor.getOption(window.monaco.editor.EditorOption.readOnly)) throw new Error('Monaco editor API is unavailable or read-only.');
            const model = editor.getModel();
            read = () => model.getValue();
            write = code => { editor.pushUndoStop(); editor.executeEdits('browser-assistant', [{ range: model.getFullModelRange(), text: code }]); editor.pushUndoStop(); };
        } else if (node.matches('.ace_editor')) {
            const editor = node.env?.editor;
            if (!editor || editor.getReadOnly()) throw new Error('Ace editor is unavailable or read-only.');
            read = () => editor.getValue(); write = code => editor.setValue(code, -1);
        } else if (node.matches('.CodeMirror')) {
            const editor = node.CodeMirror;
            if (!editor || editor.getOption('readOnly')) throw new Error('CodeMirror is unavailable or read-only.');
            read = () => editor.getValue(); write = code => editor.setValue(code);
        } else if (node.matches('.cm-editor')) {
            const content = node.querySelector<HTMLElement>('.cm-content');
            const view = (node as any).cmView?.view || (content as any)?.cmView?.view;
            if (view?.state?.doc) {
                if (content?.getAttribute('contenteditable') === 'false' || view.state.facet?.toString?.() === 'readOnly') {
                    // Check explicit contenteditable attribute when CodeMirror 6 sets editable=false.
                }
                if (content && content.getAttribute('contenteditable') === 'false') throw new Error('CodeMirror editor is read-only.');
                read = () => view.state.doc.toString();
                write = code => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: code } });
            } else {
                if (!content || content.getAttribute('contenteditable') === 'false') throw new Error('CodeMirror 6 editor is unavailable or read-only.');
                read = () => [...node.querySelectorAll('.cm-line')].map(line => line.textContent || '').join('\n');
                write = code => {
                    content.focus();
                    const selection = window.getSelection();
                    const range = document.createRange();
                    range.selectNodeContents(content);
                    selection?.removeAllRanges();
                    selection?.addRange(range);
                    const data = new DataTransfer();
                    data.setData('text/plain', code);
                    content.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true, composed: true }));
                };
            }
        } else {
            if (node.disabled || node.readOnly) throw new Error('Code editor is read-only.');
            read = () => node.value;
            write = code => {
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(node, code);
                node.dispatchEvent(new Event('input', { bubbles: true }));
                node.dispatchEvent(new Event('change', { bubbles: true }));
            };
        }
        if (operation === 'write') {
            if (typeof value !== 'string' || read() !== expected) throw new Error('Editor changed while generating code.');
            write(value);
            if (read() !== value) throw new Error('Editor did not retain the generated code.');
        }
        return { ok: true, value: read() };
    } catch (error) { return { ok: false, error: error.message }; }
}

// Run the IDE's normal paste and autosave flow. The terminal only verifies and
// grades the saved file; generated source is never passed to the shell.
async function browserAssistantOnlineIde(action: string, workspace: string, questionId: string, token: string, source: string, replace = false) {
    if (location.origin !== 'https://ide.ccbp.in' || location.pathname.replace(/\/$/, '') !== `/playground/${workspace}`) return null;
    const visible = node => node.getClientRects().length > 0;
    const inputs = [...document.querySelectorAll('.xterm-helper-textarea[aria-label="Terminal input"]')].filter(visible);
    if (inputs.length !== 1) return {ok:false,retry:inputs.length === 0,error:'A unique IDE terminal is required.'};
    const input = inputs[0] as HTMLTextAreaElement;
    const rowContainer = input.closest('.xterm')?.querySelector('.xterm-rows');
    const rows = () => [...(rowContainer?.children || [])].map(row => row.textContent.trim()).filter(Boolean);
    const finishMarker = `BA_RESULT_${token}`;
    const saveMarker = `BA_APP_JS_NOT_SAVED_${token}`;
    const reportPrefix = `https://learning.ccbp.in/ide-coding-submission/${questionId}/`;
    const reports = lines => {
        const text = lines.join('');
        return text.split(reportPrefix).slice(1).map(fragment=>fragment.match(/^[a-f0-9-]{36}/i)?.[0]).filter(Boolean);
    };
    const key = '__browserAssistantOnlineIdeRun';
    const previous = window[key];
    if (action === 'onlineIdeStatus') {
        if (previous?.token !== token) return {ok:false,error:'The IDE reloaded or its run could not be identified.'};
        const lines = rows();
        const endIdx = lines.findLastIndex(line => line.startsWith(`${finishMarker}:`));
        if (endIdx < 0) return {ok:true,done:false};
        const result = lines[endIdx];
        const cmdIdx = lines.findLastIndex((line, i) => i < endIdx && line.includes(`#BA_COMMAND_${token}`));
        const rawSlice = endIdx > 0 ? lines.slice(Math.max(0, cmdIdx >= 0 ? cmdIdx + 1 : endIdx - 40), endIdx) : [];
        const report = reports(rawSlice).find(id => !previous.reports.includes(id)) || null;
        const outputJoined = rawSlice.join(' ');
        const passed = result === `${finishMarker}:0` && Boolean(report) && /all\s+test\s*cases\s+passed/i.test(outputJoined);
        const feedback = passed ? '' : rawSlice.filter(line => !line.includes(saveMarker) && !line.includes(finishMarker)).slice(-60).join('\n');
        const currentModel = window.monaco?.editor?.getEditors?.().find(instance => {
            const dom = instance.getDomNode?.();
            return dom && visible(dom);
        })?.getModel();
        const currentCode = typeof currentModel?.getValue === 'function' ? currentModel.getValue() : '';
        return {ok:true,done:true,passed,submitted:Boolean(report),saveUnconfirmed:lines.includes(saveMarker),url:report ? reportPrefix + report : null,feedback,currentCode};
    }
    if (previous?.token === token) return {ok:false,error:'This IDE run was already started. Check the terminal.'};
    if (document.visibilityState !== 'visible') return {ok:false,retry:true,error:'Waiting for the matching IDE tab to become active.'};
    const before = rows();
    const prompt = before.at(-1)?.match(/^nxtwave@([a-z0-9_-]+):~(?:\/(?:[^:\s]+\/)*([a-z0-9._-]+))?\s*\$$/i);
    if (!prompt || prompt[1] !== workspace) return {ok:false,retry:true,error:'Waiting for the correct workspace shell prompt.'};
    if (reports(before).length && before.includes('All test cases passed')) return {ok:true,alreadyPassed:true};
    const entryNames = ['app.js', 'server.js', 'index.js', 'main.js'];
    const baseNameOf = (raw: string) => raw.split(/[/\\]/).pop()?.split(',')[0]?.trim() || '';
    const relPathFrom = (node: HTMLElement | null, fallbackName: string) => {
        const title = node?.getAttribute('title')?.trim() || '';
        const normalized = title.replace(/\\/g, '/');
        if (prompt[2]) {
            const marker = `/${prompt[2]}/`;
            const idx = normalized.indexOf(marker);
            if (idx >= 0) {
                const rel = normalized.slice(idx + marker.length);
                if (/^[a-z0-9._-]+(?:\/[a-z0-9._-]+)*\.js$/i.test(rel)) return rel;
            }
        }
        return fallbackName;
    };
    const uriMatchesEntry = (uri: string, targetPath: string) => {
        if (!uri || !uri.startsWith('file:')) return false;
        const cleanTarget = targetPath.replace(/^\/+/, '');
        return prompt[2]
            ? uri.endsWith(`/${prompt[2]}/${cleanTarget}`) || (cleanTarget.includes('/') && uri.endsWith(`/${cleanTarget}`))
            : uri.endsWith(`/${cleanTarget}`);
    };
    const findEditor = (targetPath: string) => {
        const editors = [...document.querySelectorAll('.monaco-editor[data-uri]')].filter(visible);
        const node = editors.length === 1 && editors[0];
        const uri = node && node.getAttribute('data-uri');
        return uriMatchesEntry(uri, targetPath) ? node : null;
    };
    const findFilesForName = (name: string) => {
        const direct = [...document.querySelectorAll<HTMLElement>(`div[title="${name}"],div[title$="/${name}"],[role="treeitem"][aria-label="${name}"]`)].filter(visible);
        if (direct.length) return direct;
        const jsTitleNodes = [...document.querySelectorAll<HTMLElement>('div[title$=".js"]')]
            .filter(node => visible(node) && baseNameOf(node.getAttribute('title') || '') === name);
        if (jsTitleNodes.length) return jsTitleNodes;
        return [...document.querySelectorAll<HTMLElement>('[role="treeitem"],a.label-name')].filter(node => {
            if (!visible(node)) return false;
            const aria = baseNameOf(node.getAttribute('aria-label') || '');
            if (aria === name) return true;
            const label = node.querySelector?.('.label-name')?.textContent?.trim() || (node.matches('a.label-name') ? node.textContent?.trim() : '');
            return label === name;
        });
    };
    let entryName = '';
    let entryRelPath = '';
    let editor: Element | null = null;
    for (const candidate of entryNames) {
        const openEditor = findEditor(candidate);
        if (openEditor) {
            entryName = candidate;
            entryRelPath = candidate;
            editor = openEditor;
            break;
        }
    }
    if (!editor) {
        let matchedFiles: HTMLElement[] = [];
        const matchEntry = () => {
            for (const candidate of entryNames) {
                const found = findFilesForName(candidate);
                if (found.length === 1) {
                    entryName = candidate;
                    matchedFiles = found;
                    return true;
                }
            }
            return false;
        };
        if (!matchEntry()) {
            const folderNodes = [...document.querySelectorAll<HTMLElement>('div[title=""] span,[role="treeitem"][aria-expanded="false"] span,[role="treeitem"][aria-expanded="false"] .label-name,[role="treeitem"][aria-expanded="false"]')].filter(visible);
            const targetFolder = prompt[2]
                ? folderNodes.find(node => node.textContent?.trim() === prompt[2])
                : folderNodes.find(node => {
                    const label = (node.getAttribute('aria-label') || node.textContent || '').trim();
                    return label && !/^(?:node_modules|\.git)$/i.test(label);
                });
            if (targetFolder) {
                targetFolder.click();
                await new Promise(resolve => setTimeout(resolve, 200));
                matchEntry();
            }
        }
        if (matchedFiles.length !== 1) {
            const otherJs = [...document.querySelectorAll<HTMLElement>('div[title$=".js"],[role="treeitem"][aria-label*=".js"]')].filter(visible);
            const hasUnknownJs = otherJs.some(node => {
                const base = baseNameOf(node.getAttribute('title') || node.getAttribute('aria-label') || '');
                return base.endsWith('.js') && !entryNames.includes(base);
            });
            if (hasUnknownJs || otherJs.length) {
                return {ok:false,error:'This workspace uses another entry file instead of app.js; review the Explorer files and copy the generated solution manually.'};
            }
            return {ok:false,retry:true,error:'Waiting for the workspace entry file in Explorer.'};
        }
        entryRelPath = relPathFrom(matchedFiles[0], entryName);
        if (!/^[a-z0-9._-]+(?:\/[a-z0-9._-]+)*\.js$/i.test(entryRelPath)) entryRelPath = entryName;
        matchedFiles[0].click();
        await new Promise(resolve => setTimeout(resolve, 200));
        editor = findEditor(entryRelPath) || findEditor(entryName);
    }
    if (!editor) {
        return {ok:false,retry:true,error:`Waiting for the ${entryName || 'entry file'} editor.`};
    }
    const targetFile = entryRelPath || entryName || 'app.js';
    const editorInput = editor.querySelector<HTMLTextAreaElement>('textarea.inputarea');
    const renderedCode = editor.querySelector('.view-lines');
    if (!editorInput || !renderedCode?.querySelector('.view-line')) return {ok:false,retry:true,error:`Waiting for the ${targetFile} editor input.`};
    const model = window.monaco?.editor?.getEditors?.().find(instance => instance.getDomNode() === editor)?.getModel();
    const normalizeViewText = (value: string) => value.replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').trim();
    const isEmpty = () => {
        if (model) return model.getValue() === '';
        // When global monaco API is unavailable, require the visible first and only row to be blank.
        const lineNumbers = editor.querySelectorAll('.margin-view-overlays .line-numbers');
        return lineNumbers.length === 1 && lineNumbers[0].textContent.trim() === '1'
            && renderedCode.querySelectorAll('.view-line').length === 1 && !normalizeViewText(renderedCode.textContent || '');
    };
    if (!replace && !isEmpty()) return {ok:false,error:`${targetFile} is not empty or its contents could not be checked. Review the code in the editor.`};
    const code = source.replace(/\r\n?/g, '\n');
    const bytes = new TextEncoder().encode(code);
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
    const currentEditor = () => findEditor(targetFile) || findEditor(entryName);
    if (document.visibilityState !== 'visible' || currentEditor() !== editor || (!replace && !isEmpty())) {
        return {ok:false,error:`The ${targetFile} editor changed before pasting.`};
    }
    const existingText = model ? model.getValue() : '';
    let terminalBefore = before;
    let pastedViaModel = false;
    if (model && replace && typeof model.setValue === 'function') {
        model.setValue(code);
        pastedViaModel = model.getValue() === code;
    }
    if (!pastedViaModel) {
        editorInput.focus();
        if (document.activeElement !== editorInput || editorInput.readOnly || editorInput.disabled) {
            return {ok:false,error:`The ${targetFile} editor is not available for editing.`};
        }
        if (replace && !isEmpty()) {
            const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || '');
            const selectAllInit = {
                key: 'a',
                code: 'KeyA',
                keyCode: 65,
                which: 65,
                ctrlKey: !isMac,
                metaKey: isMac,
                bubbles: true,
                cancelable: true,
                composed: true,
            };
            editorInput.dispatchEvent(new KeyboardEvent('keydown', selectAllInit));
            editorInput.dispatchEvent(new KeyboardEvent('keyup', selectAllInit));
            const clearDeadline = Date.now() + 250;
            while (!isEmpty() && Date.now() < clearDeadline) {
                await new Promise(resolve => setTimeout(resolve, 40));
            }
            if (!isEmpty()) {
                const backspaceInit = {
                    key: 'Backspace',
                    code: 'Backspace',
                    keyCode: 8,
                    which: 8,
                    bubbles: true,
                    cancelable: true,
                    composed: true,
                };
                editorInput.dispatchEvent(new KeyboardEvent('keydown', backspaceInit));
                editorInput.dispatchEvent(new KeyboardEvent('keyup', backspaceInit));
                const backspaceDeadline = Date.now() + 250;
                while (!isEmpty() && Date.now() < backspaceDeadline) {
                    await new Promise(resolve => setTimeout(resolve, 40));
                }
            }
            if (!isEmpty()) {
                const activeTab = [...document.querySelectorAll('.tab.active,.monaco-workbench .tab.active')].find(visible);
                const isDirtyTab = Boolean(activeTab?.classList?.contains('dirty') || editor.closest?.('.editor-instance')?.querySelector?.('.tab.active.dirty'));
                if (isDirtyTab) {
                    return {ok:false,error:`Clear unsaved edits in ${targetFile} before replacing it.`};
                }
                const clearMarker = `BA_CLEAR_${token}`;
                const clearCommand = `: > ${targetFile} #${clearMarker}`;
                input.focus();
                if (document.activeElement === input) {
                    const clearData = new DataTransfer();
                    clearData.setData('text/plain', clearCommand);
                    input.dispatchEvent(new ClipboardEvent('paste', {clipboardData:clearData,bubbles:true,cancelable:true}));
                    const echoDeadline = Date.now() + 1500;
                    while (Date.now() < echoDeadline && document.activeElement === input && document.visibilityState === 'visible') {
                        if (rows().join('').endsWith(`#${clearMarker}`)) {
                            input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',code:'Enter',keyCode:13,which:13,bubbles:true,cancelable:true}));
                            break;
                        }
                        await new Promise(resolve => setTimeout(resolve, 40));
                    }
                    const wipeDeadline = Date.now() + 2000;
                    while (Date.now() < wipeDeadline && document.visibilityState === 'visible') {
                        const latestRows = rows();
                        const clearedPrompt = latestRows.at(-1)?.match(/^nxtwave@([a-z0-9_-]+):~(?:\/(?:[^:\s]+\/)*([a-z0-9._-]+))?\s*\$$/i);
                        if (clearedPrompt && clearedPrompt[1] === workspace && !latestRows.at(-1)?.includes(clearMarker) && isEmpty()) {
                            terminalBefore = latestRows;
                            break;
                        }
                        await new Promise(resolve => setTimeout(resolve, 50));
                    }
                }
                editorInput.focus();
                if (document.activeElement !== editorInput || !isEmpty()) {
                    return {ok:false,error:`Could not clear existing code in ${targetFile} before replacing it.`};
                }
            }
        }
        const pasteData = new DataTransfer();
        pasteData.setData('text/plain', code);
        editorInput.dispatchEvent(new ClipboardEvent('paste', {clipboardData:pasteData,bubbles:true,cancelable:true,composed:true}));
        const pasteDeadline = Date.now() + 1500;
        const codeLines = code.split('\n').map(line => line.replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
        const significantLines = codeLines.filter(line => line.length >= 6);
        const matchPool = significantLines.length ? significantLines : codeLines;
        const candidateLines = [...new Set([...matchPool.slice(0, 4), ...matchPool.slice(-6)])];
        const didPaste = () => {
            if (model) return model.getValue() === code;
            const renderedText = normalizeViewText(renderedCode.textContent || '');
            if (!renderedText) return false;
            if (!replace) return true;
            return !candidateLines.length || candidateLines.some(line => renderedText.includes(line));
        };
        while (!didPaste() && Date.now() < pasteDeadline && document.activeElement === editorInput && currentEditor() === editor) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        if (!didPaste() || currentEditor() !== editor || document.activeElement !== editorInput || document.visibilityState !== 'visible') {
            if (model && replace && typeof model.setValue === 'function' && model.getValue() !== existingText && model.getValue() !== code) model.setValue(existingText);
            return {ok:false,error:`The IDE did not confirm the paste into ${targetFile}. Check the editor before trying again.`};
        }
    }
    // Check exact saved bytes before grading; allow time for the IDE's autosave.
    // All interpolated values have restricted alphabets.
    const saved = `printf '%s  ${targetFile}\\n' '${digest}' | sha256sum --check --status`;
    const echoMarker = `BA_COMMAND_${token}`;
    const command = `( for ba_try in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do ${saved} && break; sleep 0.5; done; if ${saved}; then node --check ${targetFile} && ccbp submit ${workspace}; else printf '%s\\n' ${saveMarker}; false; fi ); printf '\\n${finishMarker}:%s\\n' "$?" #${echoMarker}`;
    if (rows().at(-1) !== terminalBefore.at(-1)) return {ok:false,error:`Code is in ${targetFile}, but the IDE terminal changed before grading.`};
    input.focus();
    if (document.activeElement !== input) return {ok:false,error:'The IDE terminal could not be focused.'};
    const data = new DataTransfer();
    data.setData('text/plain',command);
    window[key] = {token,reports:reports(terminalBefore)};
    input.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && document.activeElement === input && document.visibilityState === 'visible') {
        if (rows().join('').endsWith(`#${echoMarker}`)) {
            input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',keyCode:13,which:13,bubbles:true,cancelable:true}));
            return {ok:true,started:true,entryFile:targetFile};
        }
        await new Promise(resolve=>setTimeout(resolve,50));
    }
    return {ok:false,error:'The IDE did not confirm terminal input. Check the terminal before running any command.'};
}

// Keep complete models on their DOM nodes in the content script's world. Ace
// recycles viewport rows when scrolling, so rendered text is not an option ID.
var browserAssistantMcqSnippetCache = new WeakMap();
function browserAssistantCacheMcqSnippets(snapshot) {
    const nodes = [...document.querySelectorAll<AssistantEditorElement>('.ace_editor,.monaco-editor,.CodeMirror')]
        .filter(node => node.getClientRects().length && !node.closest('#assistant-root'));
    if (!Array.isArray(snapshot.editorSources) || nodes.length !== snapshot.editorSources.length
        || snapshot.editorSources.some(value => typeof value !== 'string')) return;
    nodes.forEach((node, index) => browserAssistantMcqSnippetCache.set(node, snapshot.editorSources[index]));
}
function browserAssistantCachedMcqSnippet(node) {
    return browserAssistantMcqSnippetCache.get(node);
}

// Read-only snapshot of complete editor models, including offscreen lines.
// DOM .ace_line/.view-line nodes contain only the current viewport.
function browserAssistantReadMcqSnippets() {
    try {
        const completeAceDom = node => {
            const lines = [...node.querySelectorAll('.ace_line')];
            const numbers = [...node.querySelectorAll('.ace_gutter-cell')].map(item => Number((item.textContent || '').trim()));
            const bar = node.querySelector('.ace_scrollbar-v .ace_scrollbar-inner');
            if (!lines.length || numbers.length !== lines.length || !numbers.every((number,index)=>number===index+1)) return null;
            const rowHeight = lines[0].getBoundingClientRect().height;
            const totalHeight = bar ? Math.max(bar.scrollHeight || 0, parseFloat(bar.style.height) || 0) : 0;
            // No scrollbar measurement means the visible rows cannot prove
            // completeness. Never guess from the first screen of long code.
            if (!(rowHeight > 0 && totalHeight > 0) || totalHeight > rowHeight*lines.length+1) return null;
            return lines.map(line=>line.textContent || '').join('\n');
        };
        const nodes = [...document.querySelectorAll<AssistantEditorElement>('.ace_editor,.monaco-editor,.CodeMirror')]
            // MCQ pages sometimes reuse the coding editor's ID for a read-only
            // pseudocode panel. This function only reads; the background origin
            // check limits it to the learning portal, including SPA routes.
            .filter(node => node.getClientRects().length && !node.closest('#assistant-root'));
        const sources = [], editorSources = [];
        for (const node of nodes) {
            let value;
            if (node.matches('.ace_editor')) value = node.env?.editor?.getValue()
                ?? node.env?.editor?.session?.getValue() ?? completeAceDom(node);
            else if (node.matches('.CodeMirror')) value = node.CodeMirror?.getValue();
            else {
                const editor = window.monaco?.editor?.getEditors?.().find(item => item.getDomNode() === node);
                value = editor?.getModel()?.getValue();
                if (typeof value !== 'string' && nodes.length === 1) {
                    const models=window.monaco?.editor?.getModels?.() || [];
                    if (models.length===1) value=models[0].getValue();
                }
            }
            if (typeof value !== 'string') throw new Error('Full snippet editor model is unavailable; refusing to solve from partial lines.');
            editorSources.push(value);
            if (value.trim() && !sources.includes(value)) sources.push(value);
        }
        if (editorSources.join('\n').length > 50000) throw new Error('Code snippets exceed the 50000-character limit; no code was truncated.');
        return {ok:true,sources,editorSources};
    } catch (error) { return {ok:false,error:error.message}; }
}

// Runs in the page's main world. CCBP's React drag listeners receive the
// native DataTransfer object only when these events originate in this world.
async function browserAssistantOrderingDrag(prompt: string, optionTexts: string[], from: number, to: number) {
    try {
        const normalize = value => (value || '').replace(/\s+/g, ' ').trim();
        const question = document.querySelector('#generic-question-container');
        const actualPrompt = normalize(question?.querySelector('#generic-question-wrapper-id')?.textContent);
        if (!question || actualPrompt !== normalize(prompt) || !Array.isArray(optionTexts)
            || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0) return { ok: false };
        const rows = () => [...question.querySelectorAll('.drag-and-drop-option-label')]
            .map(label => ({ label, text: normalize(label.textContent), handle: label.parentElement?.querySelector('.drag-icon-container[draggable="true"]') }))
            .filter(row => row.handle);
        const before = rows();
        if (before.length !== optionTexts.length || before.some((row, index) => row.text !== normalize(optionTexts[index]))
            || from >= before.length || to >= before.length) return { ok: false };
        if (from === to) return { ok: true };
        const source = before[from].handle;
        const target = before[to].handle;
        const dataTransfer = new DataTransfer();
        dataTransfer.effectAllowed = 'move';
        const send = (node, type) => {
            const rect = node.getBoundingClientRect();
            node.dispatchEvent(new DragEvent(type, {
                bubbles: true, cancelable: true, dataTransfer,
                clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
            }));
        };
        send(source, 'dragstart');
        await new Promise(resolve => setTimeout(resolve, 220));
        send(target, 'dragenter');
        send(target, 'dragover');
        await new Promise(resolve => setTimeout(resolve, 220));
        send(target, 'drop');
        send(source, 'dragend');
        for (let attempt = 0; attempt < 10; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 160));
            const after = rows();
            if (after.length !== before.length) return { ok: false };
            if (after[to]?.text === before[from].text) return { ok: true };
        }
        return { ok: false };
    } catch (error) { return { ok: false, error: error.message }; }
}
