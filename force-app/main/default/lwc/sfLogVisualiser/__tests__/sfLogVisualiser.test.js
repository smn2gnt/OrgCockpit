import { createElement } from 'lwc';
import SfLogVisualiser from 'c/sfLogVisualiser';

const SAMPLE_LOG = [
    '62.0 APEX_CODE,FINEST;DB,INFO;CALLOUT,INFO',
    '12:00:00.00 (1000000)|EXECUTION_STARTED',
    '12:00:00.01 (2000000)|CODE_UNIT_STARTED|[EXTERNAL]|AccountTrigger',
    '12:00:00.02 (3000000)|METHOD_ENTRY|[5]|01p000000000001|AccountHelper.sync()',
    '12:00:00.03 (4000000)|VARIABLE_SCOPE_BEGIN|[10]|accId|Id|false|false',
    '12:00:00.04 (5000000)|VARIABLE_ASSIGNMENT|[10]|accId|"0015g00000ABCDEAA5"',
    '12:00:00.05 (6000000)|SOQL_EXECUTE_BEGIN|[12]|Aggregations:0|SELECT Id, Name FROM Account LIMIT 5',
    '12:00:00.07 (16000000)|SOQL_EXECUTE_END|[12]|Rows:2',
    '12:00:00.08 (17000000)|DML_BEGIN|[15]|Op:Update|Type:Account|Rows:2',
    '12:00:00.10 (27000000)|DML_END|[15]',
    '12:00:00.11 (28000000)|USER_DEBUG|[18]|DEBUG|Synced 0015g00000ABCDEAA5 successfully',
    '12:00:00.12 (29000000)|METHOD_EXIT|[5]|01p000000000001|AccountHelper.sync()',
    '12:00:00.13 (30000000)|CODE_UNIT_FINISHED|AccountTrigger',
    '12:00:00.14 (31000000)|CUMULATIVE_LIMIT_USAGE',
    '12:00:00.14 (31000000)|LIMIT_USAGE_FOR_NS|(default)|',
    '  Number of SOQL queries: 1 out of 100',
    '  Number of DML statements: 1 out of 150',
    '12:00:00.14 (31000000)|CUMULATIVE_LIMIT_USAGE_END',
    '12:00:00.15 (32000000)|EXECUTION_FINISHED'
].join('\n');

async function flushPromises() {
    for (let i = 0; i < 6; i++) {
        // eslint-disable-next-line no-await-in-loop
        await Promise.resolve();
    }
}

function findLightningButton(root, label) {
    return Array.from(root.querySelectorAll('lightning-button')).find(
        (b) => b.label === label || b.getAttribute('label') === label
    );
}

describe('c-sf-log-visualiser', () => {
    afterEach(() => {
        jest.useRealTimers();
        while (document.body.firstChild) {
            document.body.removeChild(document.body.firstChild);
        }
    });

    it('renders empty state when no log body is provided and loading spinner when loading', async () => {
        const el = createElement('c-sf-log-visualiser', { is: SfLogVisualiser });
        document.body.appendChild(el);
        await flushPromises();

        expect(el.shadowRoot.textContent).toContain('Log Visualiser & Replay Debugger');

        el.isLoading = true;
        await flushPromises();
        expect(el.shadowRoot.querySelector('[role="status"] .oc-spinner')).not.toBeNull();
    });

    it('renders summary KPIs, timeline flamegraph, zoom-to-span, and deep-links to Call Tree and Replay', async () => {
        const el = createElement('c-sf-log-visualiser', { is: SfLogVisualiser });
        el.logMetadata = { title: 'AccountTrigger', status: 'Success', userName: 'Dev User', sizeKb: '1.2' };
        el.rawLogBody = SAMPLE_LOG;
        document.body.appendChild(el);
        await flushPromises();

        expect(el.shadowRoot.textContent).toContain('AccountTrigger');
        expect(el.shadowRoot.textContent).toContain('31.0 ms');
        const spans = el.shadowRoot.querySelectorAll('button.flame-span');
        expect(spans.length).toBeGreaterThanOrEqual(4);

        const soqlSpan = Array.from(spans).find((s) => s.textContent.includes('SELECT Id, Name FROM Account'));
        expect(soqlSpan).toBeDefined();
        soqlSpan.click();
        await flushPromises();

        expect(el.shadowRoot.querySelector('.span-inspector-card').textContent).toContain('Rows: 2');

        findLightningButton(el.shadowRoot, 'Zoom to Span').click();
        await flushPromises();
        expect(el.shadowRoot.querySelector('.timeline-meta-row').textContent).not.toContain('31.0 ms');

        findLightningButton(el.shadowRoot, 'Replay from Here').click();
        await flushPromises();
        expect(el.shadowRoot.querySelector('.replay-workspace-grid')).not.toBeNull();
        expect(el.shadowRoot.querySelector('.active-step-card').textContent).toContain('SOQL_EXECUTE_BEGIN');
    });

    it('supports Call Tree expand slowest path, Analysis SOQL openquery event, and Raw Log filtering', async () => {
        const el = createElement('c-sf-log-visualiser', { is: SfLogVisualiser });
        el.rawLogBody = SAMPLE_LOG;
        document.body.appendChild(el);
        await flushPromises();

        const openQueryHandler = jest.fn();
        el.addEventListener('openquery', openQueryHandler);

        // Call Tree
        el.shadowRoot.querySelector('button.subview-tab[data-view="calltree"]').click();
        await flushPromises();
        findLightningButton(el.shadowRoot, 'Expand Slowest Path').click();
        await flushPromises();
        expect(el.shadowRoot.textContent).toContain('AccountHelper.sync()');

        // Analysis & Limits
        el.shadowRoot.querySelector('button.subview-tab[data-view="analysis"]').click();
        await flushPromises();
        expect(el.shadowRoot.textContent).toContain('Number of SOQL queries');
        const openSoqlBtn = Array.from(el.shadowRoot.querySelectorAll('button.icon-btn')).find((b) =>
            b.textContent.includes('Open in SOQL Tab')
        );
        expect(openSoqlBtn).toBeDefined();
        openSoqlBtn.click();
        expect(openQueryHandler).toHaveBeenCalledTimes(1);
        expect(openQueryHandler.mock.calls[0][0].detail.query).toBe('SELECT Id, Name FROM Account LIMIT 5');

        // Raw Log
        el.shadowRoot.querySelector('button.subview-tab[data-view="raw"]').click();
        await flushPromises();
        el.shadowRoot.querySelector('button.filter-chip[data-mode="USER_DEBUG"]').click();
        await flushPromises();
        const rawLines = el.shadowRoot.querySelectorAll('.raw-line-row');
        expect(rawLines).toHaveLength(1);
        expect(rawLines[0].textContent).toContain('Synced 0015g00000ABCDEAA5 successfully');
    });

    it('drives Replay Debugger playback, breakpoints, variable inspection, and inspectrecord event', async () => {
        jest.useFakeTimers();
        const el = createElement('c-sf-log-visualiser', { is: SfLogVisualiser });
        el.rawLogBody = SAMPLE_LOG;
        document.body.appendChild(el);
        await flushPromises();

        const inspectHandler = jest.fn();
        el.addEventListener('inspectrecord', inspectHandler);

        el.shadowRoot.querySelector('button.subview-tab[data-view="replay"]').click();
        await flushPromises();

        // Toggle breakpoint on Step index 4 (VARIABLE_ASSIGNMENT accId)
        const bpBtns = el.shadowRoot.querySelectorAll('button.bp-dot[data-step="4"]');
        expect(bpBtns).toHaveLength(1);
        bpBtns[0].click();
        await flushPromises();

        // Start playback and advance timers until breakpoint pauses it
        findLightningButton(el.shadowRoot, 'Play').click();
        await flushPromises();
        jest.advanceTimersByTime(1500);
        await flushPromises();

        expect(el.shadowRoot.querySelector('.pause-banner').textContent).toContain('Breakpoint at Step #5');
        expect(el.shadowRoot.querySelector('.var-row.var-changed').textContent).toContain('accId');

        const inspectLink = el.shadowRoot.querySelector('button.id-link');
        expect(inspectLink).not.toBeNull();
        inspectLink.click();
        expect(inspectHandler).toHaveBeenCalledWith(
            expect.objectContaining({ detail: { recordId: '0015g00000ABCDEAA5' } })
        );

        // Step forward to USER_DEBUG and check Debug Console
        findLightningButton(el.shadowRoot, 'End').click();
        await flushPromises();
        el.shadowRoot.querySelector('button.filter-chip[data-tab="console"]').click();
        await flushPromises();
        expect(el.shadowRoot.querySelector('.console-entry-msg').textContent).toContain(
            'Synced 0015g00000ABCDEAA5 successfully'
        );
    });

    it('handles modifier keys and Locker/LWS Illegal invocation guards safely in keyboard shortcuts', async () => {
        const el = createElement('c-sf-log-visualiser', { is: SfLogVisualiser });
        el.rawLogBody = SAMPLE_LOG;
        document.body.appendChild(el);
        await flushPromises();

        el.shadowRoot.querySelector('button.subview-tab[data-view="replay"]').click();
        await flushPromises();

        // 1. Pressing Control (even with throwing composedPath) must not throw or advance step
        const ctrlEvent = new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true, bubbles: true });
        Object.defineProperty(ctrlEvent, 'composedPath', {
            value: () => {
                throw new TypeError('Illegal invocation');
            }
        });
        expect(() => window.dispatchEvent(ctrlEvent)).not.toThrow();
        await flushPromises();
        expect(el.shadowRoot.querySelector('.scrubber-header').textContent).toContain('Step 1 /');

        // 2. Pressing ArrowRight with throwing composedPath / throwing proxy element still advances replay
        const arrowThrowingPath = new KeyboardEvent('keydown', {
            key: 'ArrowRight',
            bubbles: true,
            cancelable: true
        });
        const badProxy = {
            get nodeType() {
                throw new TypeError('Illegal invocation');
            }
        };
        Object.defineProperty(arrowThrowingPath, 'composedPath', {
            value: () => [badProxy]
        });
        expect(() => window.dispatchEvent(arrowThrowingPath)).not.toThrow();
        await flushPromises();
        expect(el.shadowRoot.querySelector('.scrubber-header').textContent).toContain('Step 2 /');

        // 3. Pressing ArrowRight while focused inside an input must NOT advance replay
        const watchInput = el.shadowRoot.querySelector('input.compact-watch-input');
        expect(watchInput).not.toBeNull();
        const inputArrowEvent = new KeyboardEvent('keydown', {
            key: 'ArrowRight',
            bubbles: true,
            composed: true,
            cancelable: true
        });
        watchInput.dispatchEvent(inputArrowEvent);
        await flushPromises();
        expect(el.shadowRoot.querySelector('.scrubber-header').textContent).toContain('Step 2 /');
    });

    it('ignores global replay shortcuts and stops playback when isActiveTab is false', async () => {
        const el = createElement('c-sf-log-visualiser', { is: SfLogVisualiser });
        el.rawLogBody = SAMPLE_LOG;
        el.isActiveTab = true;
        document.body.appendChild(el);
        await flushPromises();

        el.shadowRoot.querySelector('button.subview-tab[data-view="replay"]').click();
        await flushPromises();
        expect(el.shadowRoot.querySelector('.scrubber-header').textContent).toContain('Step 1 /');

        el.isActiveTab = false;
        await flushPromises();

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        await flushPromises();
        expect(el.shadowRoot.querySelector('.scrubber-header').textContent).toContain('Step 1 /');

        el.isActiveTab = true;
        await flushPromises();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        await flushPromises();
        expect(el.shadowRoot.querySelector('.scrubber-header').textContent).toContain('Step 2 /');
    });
});
