import { createElement } from 'lwc';
import SfOrgHealth from 'c/sfOrgHealth';

async function flushPromises(ticks = 8) {
    for (let i = 0; i < ticks; i++) {
        // eslint-disable-next-line no-await-in-loop
        await Promise.resolve();
    }
}

const SAMPLE_LIMITS = {
    DailyApiRequests: {
        Max: 100000,
        Remaining: 15000,
        'Workbench App': { Max: 100000, Remaining: 85000 }
    },
    DailyBulkV2QueryJobs: { Max: 10000, Remaining: 9800 },
    DataStorageMB: { Max: 500, Remaining: 25 },
    FileStorageMB: { Max: 2000, Remaining: 1500 },
    SingleEmail: { Max: 5000, Remaining: 4990 },
    HourlyTimeBasedWorkflow: { Max: 1000, Remaining: 950 },
    HourlyAsyncReportRuns: { Max: 1200, Remaining: 1200 }
};

const SAMPLE_ASYNC_JOBS = [
    {
        Id: '7070I0000000001AAA',
        JobType: 'BatchApex',
        Status: 'Processing',
        ApexClassId: '01p0I0000000001AAA',
        ApexClass: { Name: 'AccountSyncBatch' },
        JobItemsProcessed: 30,
        TotalJobItems: 100,
        NumberOfErrors: 0,
        CreatedDate: '2026-11-24T01:00:00.000Z',
        CreatedById: '0050I00000ADMINAAA',
        CreatedBy: { Name: 'Admin User' }
    },
    {
        Id: '7070I0000000002AAA',
        JobType: 'Queueable',
        Status: 'Failed',
        ApexClassId: '01p0I0000000002AAA',
        ApexClass: { Name: 'InvoiceDispatcher' },
        JobItemsProcessed: 0,
        TotalJobItems: 0,
        NumberOfErrors: 1,
        ExtendedStatus: 'System.CalloutException: Read timed out',
        CreatedDate: '2026-11-24T00:50:00.000Z',
        CompletedDate: '2026-11-24T00:50:12.000Z',
        CreatedById: '0050I00000ADMINAAA',
        CreatedBy: { Name: 'Admin User' }
    },
    {
        Id: '7070I0000000003AAA',
        JobType: 'BatchApexWorker',
        Status: 'Completed',
        ApexClassId: '01p0I0000000001AAA',
        ApexClass: { Name: 'AccountSyncBatch' },
        CreatedDate: '2026-11-24T00:40:00.000Z',
        CompletedDate: '2026-11-24T00:41:00.000Z'
    }
];

const SAMPLE_CRON_TRIGGERS = [
    {
        Id: '08e0I0000000001AAA',
        CronJobDetailId: '08a0I0000000001AAA',
        CronJobDetail: { Name: 'Hourly Invoice Sync', JobType: '7' },
        State: 'WAITING',
        CronExpression: '0 0 * * * ?',
        NextFireTime: '2026-11-24T03:00:00.000Z',
        TimesTriggered: 9,
        CreatedById: '0050I00000ADMINAAA',
        CreatedBy: { Name: 'Admin User' },
        TimeZoneSidKey: 'Australia/Sydney'
    }
];

describe('c-sf-org-health', () => {
    afterEach(() => {
        jest.useRealTimers();
        while (document.body.firstChild) {
            document.body.removeChild(document.body.firstChild);
        }
    });

    function createOrgHealth(props = {}, customHandler = null) {
        const el = createElement('c-sf-org-health', { is: SfOrgHealth });
        el.restRequestFn = jest.fn(async (path) => {
            if (typeof customHandler === 'function') {
                const custom = customHandler(path);
                if (custom !== undefined) return custom;
            }
            const decoded = decodeURIComponent(path || '');
            if (path === '/limits/') {
                return { body: SAMPLE_LIMITS };
            }
            if (path.startsWith('/query/?q=') && decoded.includes('FROM AsyncApexJob')) {
                return { body: { records: SAMPLE_ASYNC_JOBS } };
            }
            if (path.startsWith('/query/?q=') && decoded.includes('FROM CronTrigger')) {
                return { body: { records: SAMPLE_CRON_TRIGGERS } };
            }
            if (path.startsWith('/tooling/executeAnonymous/')) {
                return { body: { compiled: true, success: true } };
            }
            return { body: {} };
        });
        el.confirmWriteFn = jest.fn().mockResolvedValue(true);
        Object.assign(el, props);
        document.body.appendChild(el);
        return el;
    }

    it('lazy-loads limits, AsyncApexJob, and CronTrigger only when active, visualizes featured limits, and updates thresholds', async () => {
        const el = createOrgHealth({ bridgeReady: true, isActiveTab: false });
        await flushPromises();
        expect(el.restRequestFn).not.toHaveBeenCalled();

        const healthEvents = [];
        el.addEventListener('healthstatuschange', (e) => healthEvents.push(e.detail));

        el.isActiveTab = true;
        await flushPromises(12);

        expect(el.restRequestFn).toHaveBeenCalledTimes(3);
        expect(el.shadowRoot.querySelectorAll('.featured-limits-grid .limit-card')).toHaveLength(6);
        expect(el.shadowRoot.textContent).toContain('95%');
        expect(el.shadowRoot.textContent).toContain('1 Critical (>= 90%)');
        expect(el.shadowRoot.textContent).toContain('1 Warning (>= 75%)');
        expect(healthEvents[healthEvents.length - 1]).toMatchObject({
            warningCount: 1,
            criticalCount: 1,
            alertCount: 2,
            activeAsyncCount: 1,
            failedAsyncCount: 1,
            healthStatus: 'critical'
        });

        // Expand nested sub-limits on DailyApiRequests
        const breakdownBtn = Array.from(el.shadowRoot.querySelectorAll('.featured-limits-grid button.icon-btn')).find(
            (b) => b.dataset.limit === 'DailyApiRequests'
        );
        breakdownBtn.click();
        await flushPromises();
        expect(el.shadowRoot.textContent).toContain('Workbench App');

        // Lower warn threshold to 20% -> FileStorageMB (25%) becomes warning
        const warnInput = el.shadowRoot.querySelector('.warn-threshold-input');
        warnInput.value = '20';
        warnInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        expect(el.shadowRoot.textContent).toContain('2 Warning (>= 20%)');

        // Click View Alerting Limits -> toggles Alerts Only filter
        Array.from(el.shadowRoot.querySelectorAll('button.icon-btn'))
            .find((b) => b.textContent.includes('View Alerting Limits'))
            .click();
        await flushPromises();
        expect(el.shadowRoot.querySelectorAll('.dev-table tbody tr')).toHaveLength(3);
    });

    it('inspects AsyncApexJob errors, emits inspectrecord/openquery, enforces Safe Mode, and aborts jobs via Tooling API', async () => {
        const el = createOrgHealth({ bridgeReady: true, isActiveTab: true, readOnlyMode: true });
        await flushPromises(12);

        const inspectEvents = [];
        const queryEvents = [];
        el.addEventListener('inspectrecord', (e) => inspectEvents.push(e.detail));
        el.addEventListener('openquery', (e) => queryEvents.push(e.detail));

        // Switch to Async Apex Jobs section
        el.shadowRoot.querySelector('button[data-section="async"]').click();
        await flushPromises();

        expect(el.shadowRoot.querySelectorAll('.dev-table tbody tr')).toHaveLength(3);

        // Hide Batch Workers -> 2 jobs shown
        Array.from(el.shadowRoot.querySelectorAll('.filter-chip'))
            .find((b) => b.textContent.includes('Hide Batch Workers'))
            .click();
        await flushPromises();
        expect(el.shadowRoot.querySelectorAll('.dev-table tbody tr')).toHaveLength(2);

        // Select Failed Queueable job -> inspect ExtendedStatus and jump links
        const failedRow = el.shadowRoot.querySelector('tr[data-id="7070I0000000002AAA"]');
        failedRow.click();
        await flushPromises();
        expect(el.shadowRoot.querySelector('.error-trace-box').textContent).toContain('Read timed out');

        el.shadowRoot.querySelector('.detail-grid .id-link').click();
        expect(inspectEvents).toEqual([{ recordId: '01p0I0000000002AAA' }]);

        Array.from(el.shadowRoot.querySelectorAll('lightning-button'))
            .find((b) => b.label === 'Query Class Jobs in SOQL')
            .click();
        expect(queryEvents[0].query).toContain("ApexClassId = '01p0I0000000002AAA'");

        // Safe Mode locks Abort button on active row
        const rowAbortBtn = el.shadowRoot.querySelector('tr[data-id="7070I0000000001AAA"] button.icon-btn.danger');
        expect(rowAbortBtn.disabled).toBe(true);

        // Unlock Safe Mode and abort BatchApex job -> calls confirmWriteFn and Tooling executeAnonymous
        el.readOnlyMode = false;
        await flushPromises();
        el.shadowRoot.querySelector('tr[data-id="7070I0000000001AAA"] button.icon-btn.danger').click();
        await flushPromises(12);

        expect(el.confirmWriteFn).toHaveBeenCalledWith({
            operationType: 'job_abort',
            objectName: 'BatchApex: AccountSyncBatch',
            recordCount: 1,
            recordId: '7070I0000000001AAA'
        });
        expect(el.restRequestFn).toHaveBeenCalledWith(
            `/tooling/executeAnonymous/?anonymousBody=${encodeURIComponent("System.abortJob('7070I0000000001AAA');")}`,
            'GET'
        );
    });

    it('renders CronTrigger scheduled jobs, decodes job types, and aborts scheduled jobs', async () => {
        const el = createOrgHealth({ bridgeReady: true, isActiveTab: true });
        await flushPromises(12);

        el.shadowRoot.querySelector('button[data-section="scheduled"]').click();
        await flushPromises();

        expect(el.shadowRoot.textContent).toContain('Hourly Invoice Sync');
        expect(el.shadowRoot.textContent).toContain('Scheduled Apex');
        expect(el.shadowRoot.textContent).toContain('0 0 * * * ?');

        el.shadowRoot.querySelector('tr[data-id="08e0I0000000001AAA"] button.icon-btn.danger').click();
        await flushPromises(12);

        expect(el.restRequestFn).toHaveBeenCalledWith(
            `/tooling/executeAnonymous/?anonymousBody=${encodeURIComponent("System.abortJob('08e0I0000000001AAA');")}`,
            'GET'
        );
    });

    it('polls on auto-refresh interval while active, pauses when hidden, and cleans up on disconnect', async () => {
        jest.useFakeTimers();
        const el = createOrgHealth({ bridgeReady: true, isActiveTab: true });
        await flushPromises(12);
        expect(el.restRequestFn).toHaveBeenCalledTimes(3);

        const pollSelect = el.shadowRoot.querySelector('.auto-refresh-select');
        pollSelect.value = '5';
        pollSelect.dispatchEvent(new CustomEvent('change'));
        await flushPromises();

        jest.advanceTimersByTime(5000);
        await flushPromises(12);
        expect(el.restRequestFn).toHaveBeenCalledTimes(6);

        // Switching to another tab pauses auto-refresh
        el.isActiveTab = false;
        await flushPromises();
        jest.advanceTimersByTime(10000);
        await flushPromises();
        expect(el.restRequestFn).toHaveBeenCalledTimes(6);

        // Switching back re-arms polling
        el.isActiveTab = true;
        await flushPromises();
        jest.advanceTimersByTime(5000);
        await flushPromises(12);
        expect(el.restRequestFn).toHaveBeenCalledTimes(9);
    });

    it('supports Watch/Unwatch on active jobs, polls watched jobs in background, and emits watchedjobfailed on failure', async () => {
        jest.useFakeTimers();
        let watchedFailed = false;
        const el = createOrgHealth({ bridgeReady: true, isActiveTab: true }, (path) => {
            if (path.startsWith('/query/?q=') && decodeURIComponent(path).includes('WHERE Id IN')) {
                return {
                    body: {
                        records: [
                            {
                                ...SAMPLE_ASYNC_JOBS[0],
                                Status: watchedFailed ? 'Failed' : 'Processing',
                                NumberOfErrors: watchedFailed ? 2 : 0,
                                ExtendedStatus: watchedFailed ? 'System.LimitException: Too many SOQL queries: 101' : ''
                            }
                        ]
                    }
                };
            }
            return undefined;
        });
        await flushPromises(12);

        const failedAlerts = [];
        el.addEventListener('watchedjobfailed', (e) => failedAlerts.push(e.detail));

        // Switch to Async section and watch Processing job 7070I0000000001AAA
        el.shadowRoot.querySelector('button[data-section="async"]').click();
        await flushPromises();

        const watchBtn = el.shadowRoot.querySelector('button[data-action="watch-job"][data-id="7070I0000000001AAA"]');
        expect(watchBtn).not.toBeNull();
        expect(watchBtn.textContent.trim()).toBe('Watch');
        watchBtn.click();
        await flushPromises();
        expect(watchBtn.textContent.trim()).toBe('Watching');

        // Navigate away from Org Health tab -> watched job still polls in background
        el.isActiveTab = false;
        await flushPromises();

        watchedFailed = true;
        jest.advanceTimersByTime(15000);
        await flushPromises(12);

        expect(failedAlerts).toHaveLength(1);
        expect(failedAlerts[0]).toMatchObject({
            jobId: '7070I0000000001AAA',
            className: 'AccountSyncBatch',
            status: 'Failed',
            numberOfErrors: 2
        });

        // focusAsyncJob switches back to Async section and selects the job
        el.focusAsyncJob('7070I0000000001AAA');
        await flushPromises();
        expect(el.shadowRoot.querySelector('.error-trace-box').textContent).toContain('Too many SOQL queries');
    });
});
