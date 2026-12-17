import {
    FEATURED_LIMIT_KEYS,
    buildAbortJobAnonymousApex,
    buildLimitsCsv,
    categorizeLimit,
    decodeCronJobType,
    filterAsyncJobs,
    filterCronJobs,
    filterOrgLimits,
    formatDurationMs,
    formatLimitLabel,
    normalizeAsyncApexJobs,
    normalizeCronTriggers,
    parseAnonymousApexAbortResult,
    parseOrgLimits
} from '../orgHealthHelper';

describe('orgHealthHelper', () => {
    it('parses org limits, computes severity, handles Max=0, negative Remaining overage, and nested subLimits', () => {
        const raw = {
            DailyApiRequests: {
                Max: 100000,
                Remaining: 20000,
                'Salesforce Mobile App': { Max: 100000, Remaining: 95000 },
                'Workbench App': { Max: 100000, Remaining: 85000 }
            },
            DailyBulkV2QueryJobs: { Max: 10000, Remaining: 9900 },
            DataStorageMB: { Max: 500, Remaining: -25 },
            FileStorageMB: { Max: 2000, Remaining: 400 },
            SingleEmail: { Max: 5000, Remaining: 5000 },
            HourlyTimeBasedWorkflow: { Max: 1000, Remaining: 900 },
            ScratchOrgs: { Max: 0, Remaining: 0 }
        };

        const parsed = parseOrgLimits(raw, { warnThreshold: 75, criticalThreshold: 90 });

        expect(parsed.featuredLimits.map((l) => l.apiName)).toEqual(FEATURED_LIMIT_KEYS);
        expect(parsed.summary).toEqual({
            totalLimits: 7,
            warningCount: 2,
            criticalCount: 1,
            alertCount: 3,
            healthStatus: 'critical'
        });

        const api = parsed.featuredLimits.find((l) => l.apiName === 'DailyApiRequests');
        expect(api.used).toBe(80000);
        expect(api.percentUsed).toBe(80);
        expect(api.severity).toBe('warning');
        expect(api.hasSubLimits).toBe(true);
        expect(api.subLimits[0].name).toBe('Workbench App');
        expect(api.subLimits[0].used).toBe(15000);

        const dataStorage = parsed.featuredLimits.find((l) => l.apiName === 'DataStorageMB');
        expect(dataStorage.used).toBe(525);
        expect(dataStorage.percentUsed).toBe(105);
        expect(dataStorage.barWidthPercent).toBe(100);
        expect(dataStorage.isOverage).toBe(true);
        expect(dataStorage.severity).toBe('critical');
        expect(dataStorage.badgeLabel).toBe('OVERAGE');

        const unallocated = parsed.allLimits.find((l) => l.apiName === 'ScratchOrgs');
        expect(unallocated.severity).toBe('unallocated');
        expect(unallocated.percentUsed).toBe(0);

        expect(formatLimitLabel('DailyApiRequests')).toBe('Daily API Requests');
        expect(categorizeLimit('FileStorageMB')).toBe('storage');
        expect(categorizeLimit('SingleEmail')).toBe('email');

        const alerts = filterOrgLimits(parsed.allLimits, { alertsOnly: true, sortBy: 'name' });
        expect(alerts.map((a) => a.apiName)).toEqual(['DailyApiRequests', 'DataStorageMB', 'FileStorageMB']);

        const csv = buildLimitsCsv(alerts);
        expect(csv).toContain('API Name,Label,Category,Used,Max,Remaining,Percent Used,Severity');
        expect(csv).toContain('DataStorageMB');
    });

    it('normalizes and filters AsyncApexJob records including Batch progress, Holding Flex Queue, and errors', () => {
        const nowMs = new Date('2026-11-24T02:00:10.000Z').getTime();
        const records = [
            {
                Id: '7070I0000000001AAA',
                JobType: 'BatchApex',
                Status: 'Processing',
                ApexClassId: '01p0I0000000001AAA',
                ApexClass: { Name: 'AccountCleanupBatch' },
                JobItemsProcessed: 45,
                TotalJobItems: 100,
                NumberOfErrors: 0,
                CreatedDate: '2026-11-24T02:00:00.000Z',
                CreatedById: '0050I00000ADMINAAA',
                CreatedBy: { Name: 'Admin User' }
            },
            {
                Id: '7070I0000000002AAA',
                JobType: 'Queueable',
                Status: 'Failed',
                ApexClassId: '01p0I0000000002AAA',
                ApexClass: { Name: 'OrderSyncQueueable' },
                JobItemsProcessed: 0,
                TotalJobItems: 0,
                NumberOfErrors: 1,
                ExtendedStatus: 'First error: System.NullPointerException: Attempt to de-reference a null object',
                CreatedDate: '2026-11-24T01:55:00.000Z',
                CompletedDate: '2026-11-24T01:55:05.000Z'
            },
            {
                Id: '7070I0000000003AAA',
                JobType: 'BatchApex',
                Status: 'Holding',
                ApexClass: { Name: 'NightlyRollupBatch' },
                CreatedDate: '2026-11-24T01:50:00.000Z'
            },
            {
                Id: '7070I0000000004AAA',
                JobType: 'BatchApexWorker',
                Status: 'Completed',
                ApexClass: { Name: 'AccountCleanupBatch' },
                CreatedDate: '2026-11-24T01:40:00.000Z',
                CompletedDate: '2026-11-24T01:41:00.000Z'
            }
        ];

        const { jobs, summary } = normalizeAsyncApexJobs(records, nowMs);
        expect(summary).toEqual({
            total: 4,
            activeCount: 2,
            holdingCount: 1,
            failedCount: 1,
            completedCount: 1,
            abortedCount: 0
        });

        expect(jobs[0].progressPercent).toBe(45);
        expect(jobs[0].canAbort).toBe(true);
        expect(jobs[0].durationLabel).toBe('10.0s');
        expect(jobs[1].hasError).toBe(true);
        expect(jobs[1].canAbort).toBe(false);
        expect(jobs[2].isHolding).toBe(true);

        expect(formatDurationMs('2026-11-24T01:00:00.000Z', '2026-11-24T02:05:00.000Z')).toBe('1h 5m');

        expect(filterAsyncJobs(jobs, { errorsOnly: true })).toHaveLength(1);
        expect(filterAsyncJobs(jobs, { hideBatchWorkers: true })).toHaveLength(3);
        expect(filterAsyncJobs(jobs, { status: 'active' })).toHaveLength(2);
        expect(filterAsyncJobs(jobs, { searchTerm: 'nullpointer' })).toHaveLength(1);
    });

    it('normalizes and filters CronTrigger / CronJobDetail scheduled jobs', () => {
        expect(decodeCronJobType('7')).toBe('Scheduled Apex');
        expect(decodeCronJobType('6')).toBe('Scheduled Flow');

        const { jobs, summary } = normalizeCronTriggers([
            {
                Id: '08e0I0000000001AAA',
                CronJobDetailId: '08a0I0000000001AAA',
                CronJobDetail: { Name: 'Hourly Order Sync', JobType: '7' },
                State: 'WAITING',
                CronExpression: '0 0 * * * ?',
                NextFireTime: '2026-11-24T03:00:00.000Z',
                TimesTriggered: 12,
                CreatedBy: { Name: 'Admin User' }
            },
            {
                Id: '08e0I0000000002AAA',
                CronJobDetail: { Name: 'Weekly Snapshot', JobType: '4' },
                State: 'COMPLETE',
                CronExpression: '0 0 1 ? * SUN',
                TimesTriggered: 4
            }
        ]);

        expect(summary).toEqual({
            total: 2,
            waitingCount: 1,
            executingCount: 0,
            errorCount: 0,
            pausedCount: 0,
            scheduledApexCount: 1
        });
        expect(jobs[0].canAbort).toBe(true);
        expect(jobs[1].canAbort).toBe(false);

        expect(filterCronJobs(jobs, { scheduledApexOnly: true })).toHaveLength(1);
        expect(filterCronJobs(jobs, { state: 'COMPLETE' })).toHaveLength(1);
        expect(filterCronJobs(jobs, { searchTerm: 'hourly' })).toHaveLength(1);
    });

    it('validates job IDs strictly before building System.abortJob Apex and parses Tooling executeAnonymous results', () => {
        expect(buildAbortJobAnonymousApex('7070I0000000001AAA')).toBe("System.abortJob('7070I0000000001AAA');");
        expect(buildAbortJobAnonymousApex('08e0I0000000001AAA')).toBe("System.abortJob('08e0I0000000001AAA');");
        expect(() => buildAbortJobAnonymousApex('0010I0000000001AAA')).toThrow(/707.*08e/);
        expect(() => buildAbortJobAnonymousApex("7070I0000000001'; delete [SELECT Id FROM Account];//")).toThrow();

        expect(parseAnonymousApexAbortResult({ compiled: true, success: true })).toEqual({ ok: true, error: '' });
        expect(parseAnonymousApexAbortResult({ compiled: false, compileProblem: 'Syntax error' })).toEqual({
            ok: false,
            error: 'Syntax error'
        });
        expect(
            parseAnonymousApexAbortResult({ compiled: true, success: false, exceptionMessage: 'Job already completed' })
        ).toEqual({
            ok: false,
            error: 'Job already completed'
        });
    });
});
