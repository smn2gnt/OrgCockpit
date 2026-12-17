import { buildCsvString, isValidSalesforceId, to18CharId } from 'c/orgCockpitService';

export const FEATURED_LIMIT_KEYS = [
    'DailyApiRequests',
    'DailyBulkV2QueryJobs',
    'DataStorageMB',
    'FileStorageMB',
    'SingleEmail',
    'HourlyTimeBasedWorkflow'
];

export const DEFAULT_WARN_THRESHOLD = 75;
export const DEFAULT_CRITICAL_THRESHOLD = 90;

export const ABORTABLE_ASYNC_STATUSES = new Set(['Holding', 'Queued', 'Preparing', 'Processing']);

export const ABORTABLE_CRON_STATES = new Set([
    'WAITING',
    'ACQUIRED',
    'EXECUTING',
    'PAUSED',
    'BLOCKED',
    'PAUSED_BLOCKED',
    'ERROR'
]);

export const CRON_JOB_TYPE_LABELS = {
    1: 'Data Export',
    3: 'Dashboard Refresh',
    4: 'Reporting Snapshot',
    6: 'Scheduled Flow',
    7: 'Scheduled Apex',
    8: 'Report Run',
    9: 'Batch Job',
    A: 'Reporting Notification'
};

const FEATURED_LABELS = {
    DailyApiRequests: 'Daily API Requests',
    DailyBulkV2QueryJobs: 'Daily Bulk V2 Query Jobs',
    DataStorageMB: 'Data Storage (MB)',
    FileStorageMB: 'File Storage (MB)',
    SingleEmail: 'Single Email',
    HourlyTimeBasedWorkflow: 'Hourly Time-Based Workflow'
};

export function formatLimitLabel(apiName) {
    const key = String(apiName || '').trim();
    if (!key) return '';
    if (FEATURED_LABELS[key]) return FEATURED_LABELS[key];
    return key
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .replace(/\bMB$/, '(MB)');
}

export function categorizeLimit(apiName) {
    const name = String(apiName || '');
    if (/StorageMB$/i.test(name)) return 'storage';
    if (/(Email|MassEmail|SingleEmail)/i.test(name)) return 'email';
    if (/(Streaming|PlatformEvent|ChangeEvent|EventDelivery|EventPublishing)/i.test(name)) return 'events';
    if (/(AsyncApex|TimeBasedWorkflow|Scheduled|Flow|Dashboard|Reporting|AsyncReportRuns)/i.test(name)) {
        return 'async';
    }
    if (/(Api|Bulk|Connect|OData|Callout)/i.test(name)) return 'api';
    return 'other';
}

function buildLimitBadgeAndSeverity(max, remaining, percentUsed, warn, critical) {
    const isOverage = remaining < 0;
    if (max <= 0) {
        return {
            severity: 'unallocated',
            badgeLabel: 'N/A',
            badgeClass: 'type-badge badge-muted',
            cardClass: 'limit-card limit-unallocated',
            barClass: 'limit-bar-fill fill-unallocated',
            isAlert: false
        };
    }
    if (percentUsed >= critical || isOverage) {
        return {
            severity: 'critical',
            badgeLabel: isOverage ? 'OVERAGE' : 'CRITICAL',
            badgeClass: 'type-badge badge-critical',
            cardClass: 'limit-card limit-critical',
            barClass: 'limit-bar-fill fill-critical',
            isAlert: true
        };
    }
    if (percentUsed >= warn) {
        return {
            severity: 'warning',
            badgeLabel: 'WARNING',
            badgeClass: 'type-badge badge-warn',
            cardClass: 'limit-card limit-warning',
            barClass: 'limit-bar-fill fill-warning',
            isAlert: true
        };
    }
    return {
        severity: 'ok',
        badgeLabel: 'OK',
        badgeClass: 'type-badge badge-ok',
        cardClass: 'limit-card limit-ok',
        barClass: 'limit-bar-fill fill-ok',
        isAlert: false
    };
}

function extractSubLimits(limitObj, warn, critical) {
    const subLimits = [];
    Object.keys(limitObj).forEach((subKey) => {
        if (subKey === 'Max' || subKey === 'Remaining') return;
        const subVal = limitObj[subKey];
        if (!subVal || typeof subVal !== 'object') return;
        if (typeof subVal.Max !== 'number' || typeof subVal.Remaining !== 'number') return;

        const max = subVal.Max;
        const remaining = subVal.Remaining;
        const used = Math.max(0, max - remaining);
        const percentUsed = max > 0 ? Math.round((used / max) * 1000) / 10 : 0;
        const meta = buildLimitBadgeAndSeverity(max, remaining, percentUsed, warn, critical);
        subLimits.push({
            name: subKey,
            max,
            remaining,
            used,
            percentUsed,
            percentLabel: max <= 0 ? '0%' : `${percentUsed}%`,
            formattedUsed: used.toLocaleString(),
            formattedMax: max.toLocaleString(),
            severity: meta.severity,
            badgeClass: meta.badgeClass
        });
    });

    subLimits.sort((a, b) => b.used - a.used || a.name.localeCompare(b.name));
    return subLimits;
}

export function parseOrgLimits(
    rawLimits,
    { warnThreshold = DEFAULT_WARN_THRESHOLD, criticalThreshold = DEFAULT_CRITICAL_THRESHOLD } = {}
) {
    const parsedWarn = Number(warnThreshold);
    const warn = Number.isFinite(parsedWarn) ? Math.min(99, Math.max(1, parsedWarn)) : DEFAULT_WARN_THRESHOLD;
    const parsedCrit = Number(criticalThreshold);
    const critical = Number.isFinite(parsedCrit)
        ? Math.min(100, Math.max(warn, parsedCrit))
        : Math.max(warn, DEFAULT_CRITICAL_THRESHOLD);

    if (!rawLimits || typeof rawLimits !== 'object') {
        return {
            featuredLimits: [],
            allLimits: [],
            alertLimits: [],
            summary: {
                totalLimits: 0,
                warningCount: 0,
                criticalCount: 0,
                alertCount: 0,
                healthStatus: 'healthy'
            }
        };
    }

    const byKey = new Map();
    const allLimits = [];

    Object.entries(rawLimits).forEach(([apiName, val]) => {
        if (!val || typeof val !== 'object') return;
        if (typeof val.Max !== 'number' || typeof val.Remaining !== 'number') return;

        const max = val.Max;
        const remaining = val.Remaining;
        const used = Math.max(0, max - remaining);
        const percentUsed = max > 0 ? Math.round((used / max) * 1000) / 10 : 0;
        const barWidthPercent = Math.min(100, Math.max(0, percentUsed));
        const unitSuffix = apiName.endsWith('MB') ? ' MB' : '';
        const meta = buildLimitBadgeAndSeverity(max, remaining, percentUsed, warn, critical);
        const subLimits = extractSubLimits(val, warn, critical);

        const item = {
            apiName,
            label: formatLimitLabel(apiName),
            category: categorizeLimit(apiName),
            max,
            remaining,
            used,
            percentUsed,
            barWidthPercent,
            barStyle: `width: ${barWidthPercent}%`,
            isOverage: remaining < 0,
            isFeatured: FEATURED_LIMIT_KEYS.includes(apiName),
            unitSuffix,
            formattedUsed: `${used.toLocaleString()}${unitSuffix}`,
            formattedMax: `${max.toLocaleString()}${unitSuffix}`,
            formattedRemaining: `${remaining.toLocaleString()}${unitSuffix}`,
            percentLabel: max <= 0 ? '0% (N/A)' : `${percentUsed}%`,
            subLimits,
            hasSubLimits: subLimits.length > 0,
            ...meta
        };

        byKey.set(apiName, item);
        allLimits.push(item);
    });

    allLimits.sort((a, b) => b.percentUsed - a.percentUsed || b.used - a.used || a.apiName.localeCompare(b.apiName));

    const featuredLimits = FEATURED_LIMIT_KEYS.map((key) => byKey.get(key)).filter(Boolean);
    const alertLimits = allLimits.filter((item) => item.isAlert);
    const warningCount = alertLimits.filter((item) => item.severity === 'warning').length;
    const criticalCount = alertLimits.filter((item) => item.severity === 'critical').length;
    const alertCount = warningCount + criticalCount;
    const healthStatus = criticalCount > 0 ? 'critical' : warningCount > 0 ? 'warning' : 'healthy';

    return {
        featuredLimits,
        allLimits,
        alertLimits,
        summary: {
            totalLimits: allLimits.length,
            warningCount,
            criticalCount,
            alertCount,
            healthStatus
        }
    };
}

export function filterOrgLimits(
    allLimits = [],
    { searchTerm = '', category = 'all', alertsOnly = false, sortBy = 'usage' } = {}
) {
    const q = String(searchTerm || '')
        .trim()
        .toLowerCase();
    const list = (Array.isArray(allLimits) ? allLimits : []).filter((item) => {
        if (!item) return false;
        if (alertsOnly && !item.isAlert) return false;
        if (category && category !== 'all' && item.category !== category) return false;
        if (!q) return true;
        const subMatch = (item.subLimits || []).some((sub) => sub.name.toLowerCase().includes(q));
        return (
            item.apiName.toLowerCase().includes(q) ||
            item.label.toLowerCase().includes(q) ||
            item.category.toLowerCase().includes(q) ||
            subMatch
        );
    });

    const sorted = [...list];
    if (sortBy === 'name') {
        sorted.sort((a, b) => a.apiName.localeCompare(b.apiName));
    } else {
        sorted.sort((a, b) => b.percentUsed - a.percentUsed || b.used - a.used || a.apiName.localeCompare(b.apiName));
    }
    return sorted;
}

export function buildLimitsCsv(limitsList = []) {
    const headers = ['API Name', 'Label', 'Category', 'Used', 'Max', 'Remaining', 'Percent Used', 'Severity'];
    const rows = (Array.isArray(limitsList) ? limitsList : []).map((l) => [
        l.apiName,
        l.label,
        l.category,
        l.used,
        l.max,
        l.remaining,
        `${l.percentUsed}%`,
        l.severity
    ]);
    return buildCsvString(headers, rows);
}

function formatShortTimestamp(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString();
}

export function formatDurationMs(startIso, endIso, nowMs = Date.now()) {
    if (!startIso) return '—';
    const startMs = new Date(startIso).getTime();
    if (Number.isNaN(startMs)) return '—';
    let endMs = nowMs;
    if (endIso) {
        const parsedEnd = new Date(endIso).getTime();
        if (!Number.isNaN(parsedEnd)) {
            endMs = parsedEnd;
        }
    }
    const diffMs = Math.max(0, endMs - startMs);
    if (diffMs < 1000) return `${diffMs} ms`;
    if (diffMs < 60000) return `${(diffMs / 1000).toFixed(1)}s`;
    if (diffMs < 3600000) {
        const mins = Math.floor(diffMs / 60000);
        const secs = Math.floor((diffMs % 60000) / 1000);
        return `${mins}m ${secs}s`;
    }
    const hours = Math.floor(diffMs / 3600000);
    const mins = Math.floor((diffMs % 3600000) / 60000);
    return `${hours}h ${mins}m`;
}

function resolveAsyncStatusBadgeClass(status) {
    if (status === 'Completed') return 'type-badge badge-ok';
    if (status === 'Failed') return 'type-badge badge-critical';
    if (status === 'Holding') return 'type-badge badge-warn';
    if (status === 'Queued' || status === 'Preparing' || status === 'Processing') {
        return 'type-badge badge-active';
    }
    return 'type-badge badge-muted';
}

export function normalizeAsyncApexJobs(records = [], nowMs = Date.now()) {
    const jobs = (Array.isArray(records) ? records : [])
        .filter((r) => r && r.Id)
        .map((r) => {
            const id = to18CharId(r.Id) || String(r.Id);
            const status = String(r.Status || 'Unknown');
            const jobType = String(r.JobType || 'Apex');
            const apexClassId = r.ApexClassId ? to18CharId(r.ApexClassId) || String(r.ApexClassId) : '';
            const apexClassName = (r.ApexClass && r.ApexClass.Name) || '(Anonymous / System)';
            const methodName = r.MethodName ? String(r.MethodName) : '';
            const processed = Number(r.JobItemsProcessed || 0);
            const totalItems = Number(r.TotalJobItems || 0);
            const hasProgress = totalItems > 0;
            const progressPercent = hasProgress ? Math.min(100, Math.round((processed / totalItems) * 100)) : 0;
            const numberOfErrors = Number(r.NumberOfErrors || 0);
            const extendedStatus = r.ExtendedStatus ? String(r.ExtendedStatus) : '';
            const hasError = status === 'Failed' || numberOfErrors > 0 || Boolean(extendedStatus);
            const createdById = r.CreatedById ? to18CharId(r.CreatedById) || String(r.CreatedById) : '';
            const createdByName = (r.CreatedBy && r.CreatedBy.Name) || createdById || 'System';
            const parentJobId = r.ParentJobId ? to18CharId(r.ParentJobId) || String(r.ParentJobId) : '';
            const isActive = ABORTABLE_ASYNC_STATUSES.has(status);
            const isHolding = status === 'Holding';
            const canAbort = isActive && isValidSalesforceId(id);

            const searchableText = [
                id,
                jobType,
                status,
                apexClassName,
                methodName,
                extendedStatus,
                createdByName,
                parentJobId
            ]
                .filter(Boolean)
                .join(' ')
                .toLowerCase();

            return {
                id,
                jobType,
                status,
                apexClassId,
                apexClassName,
                methodName,
                displayTitle: methodName ? `${apexClassName}.${methodName}` : apexClassName,
                jobItemsProcessed: processed,
                totalJobItems: totalItems,
                hasProgress,
                progressPercent,
                progressStyle: `width: ${progressPercent}%`,
                progressLabel: hasProgress ? `${processed} / ${totalItems} (${progressPercent}%)` : '—',
                numberOfErrors,
                extendedStatus,
                hasError,
                createdDate: r.CreatedDate || '',
                completedDate: r.CompletedDate || '',
                formattedCreated: formatShortTimestamp(r.CreatedDate),
                formattedCompleted: formatShortTimestamp(r.CompletedDate),
                durationLabel: formatDurationMs(r.CreatedDate, r.CompletedDate, nowMs),
                createdById,
                createdByName,
                parentJobId,
                lastProcessed: r.LastProcessed || '',
                lastProcessedOffset:
                    r.LastProcessedOffset !== null && r.LastProcessedOffset !== undefined
                        ? r.LastProcessedOffset
                        : null,
                isActive,
                isHolding,
                isBatchWorker: jobType === 'BatchApexWorker',
                canAbort,
                statusBadgeClass: resolveAsyncStatusBadgeClass(status),
                jobTypeBadgeClass: 'type-badge',
                searchableText
            };
        });

    const summary = {
        total: jobs.length,
        activeCount: jobs.filter((j) => j.isActive).length,
        holdingCount: jobs.filter((j) => j.isHolding).length,
        failedCount: jobs.filter((j) => j.status === 'Failed' || j.numberOfErrors > 0).length,
        completedCount: jobs.filter((j) => j.status === 'Completed').length,
        abortedCount: jobs.filter((j) => j.status === 'Aborted').length
    };

    return { jobs, summary };
}

export function filterAsyncJobs(
    jobs = [],
    { searchTerm = '', jobType = 'all', status = 'all', errorsOnly = false, hideBatchWorkers = false } = {}
) {
    const q = String(searchTerm || '')
        .trim()
        .toLowerCase();
    return (Array.isArray(jobs) ? jobs : []).filter((job) => {
        if (!job) return false;
        if (hideBatchWorkers && job.isBatchWorker) return false;
        if (errorsOnly && !job.hasError) return false;
        if (jobType && jobType !== 'all' && job.jobType !== jobType) return false;
        if (status && status !== 'all') {
            if (status === 'active') {
                if (!job.isActive) return false;
            } else if (job.status !== status) {
                return false;
            }
        }
        if (q && !(job.searchableText || '').includes(q)) return false;
        return true;
    });
}

export function decodeCronJobType(code) {
    const key = String(code || '')
        .trim()
        .toUpperCase();
    if (!key) return 'Unknown';
    return CRON_JOB_TYPE_LABELS[key] || `Type ${key}`;
}

function resolveCronStateBadgeClass(state) {
    if (state === 'WAITING') return 'type-badge badge-active';
    if (state === 'EXECUTING' || state === 'ACQUIRED') return 'type-badge badge-ok';
    if (state === 'ERROR') return 'type-badge badge-critical';
    if (state === 'PAUSED' || state === 'BLOCKED' || state === 'PAUSED_BLOCKED') {
        return 'type-badge badge-warn';
    }
    return 'type-badge badge-muted';
}

export function normalizeCronTriggers(records = []) {
    const jobs = (Array.isArray(records) ? records : [])
        .filter((r) => r && r.Id)
        .map((r) => {
            const id = to18CharId(r.Id) || String(r.Id);
            const cronJobDetailId = r.CronJobDetailId ? to18CharId(r.CronJobDetailId) || String(r.CronJobDetailId) : '';
            const jobName = (r.CronJobDetail && r.CronJobDetail.Name) || id;
            const jobTypeCode = String((r.CronJobDetail && r.CronJobDetail.JobType) || '');
            const jobTypeLabel = decodeCronJobType(jobTypeCode);
            const state = String(r.State || 'UNKNOWN').toUpperCase();
            const ownerId = r.OwnerId ? to18CharId(r.OwnerId) || String(r.OwnerId) : '';
            const createdById = r.CreatedById ? to18CharId(r.CreatedById) || String(r.CreatedById) : '';
            const createdByName = (r.CreatedBy && r.CreatedBy.Name) || createdById || ownerId || 'System';
            const cronExpression = String(r.CronExpression || '');
            const canAbort = ABORTABLE_CRON_STATES.has(state) && isValidSalesforceId(id);

            const searchableText = [id, jobName, jobTypeLabel, state, cronExpression, createdByName]
                .filter(Boolean)
                .join(' ')
                .toLowerCase();

            return {
                id,
                cronJobDetailId,
                jobName,
                jobTypeCode,
                jobTypeLabel,
                isScheduledApex: jobTypeCode === '7',
                state,
                cronExpression,
                nextFireTime: r.NextFireTime || '',
                previousFireTime: r.PreviousFireTime || '',
                startTime: r.StartTime || '',
                endTime: r.EndTime || '',
                formattedNextFire: formatShortTimestamp(r.NextFireTime),
                formattedPrevFire: formatShortTimestamp(r.PreviousFireTime),
                formattedStartTime: formatShortTimestamp(r.StartTime),
                formattedEndTime: formatShortTimestamp(r.EndTime),
                timesTriggered: Number(r.TimesTriggered || 0),
                ownerId,
                createdById,
                createdByName,
                timeZoneSidKey: r.TimeZoneSidKey || '',
                canAbort,
                stateBadgeClass: resolveCronStateBadgeClass(state),
                searchableText
            };
        });

    const summary = {
        total: jobs.length,
        waitingCount: jobs.filter((j) => j.state === 'WAITING').length,
        executingCount: jobs.filter((j) => j.state === 'EXECUTING' || j.state === 'ACQUIRED').length,
        errorCount: jobs.filter((j) => j.state === 'ERROR').length,
        pausedCount: jobs.filter((j) => j.state === 'PAUSED' || j.state === 'BLOCKED' || j.state === 'PAUSED_BLOCKED')
            .length,
        scheduledApexCount: jobs.filter((j) => j.isScheduledApex).length
    };

    return { jobs, summary };
}

export function filterCronJobs(jobs = [], { searchTerm = '', state = 'all', scheduledApexOnly = false } = {}) {
    const q = String(searchTerm || '')
        .trim()
        .toLowerCase();
    return (Array.isArray(jobs) ? jobs : []).filter((job) => {
        if (!job) return false;
        if (scheduledApexOnly && !job.isScheduledApex) return false;
        if (state && state !== 'all' && job.state !== state) return false;
        if (q && !(job.searchableText || '').includes(q)) return false;
        return true;
    });
}

export function buildAbortJobAnonymousApex(jobId) {
    const clean = String(jobId || '').trim();
    if (!isValidSalesforceId(clean)) {
        throw new Error('Invalid Salesforce Job ID.');
    }
    const id18 = to18CharId(clean);
    if (!id18.startsWith('707') && !id18.startsWith('08e')) {
        throw new Error('Job ID must be an AsyncApexJob (707) or CronTrigger (08e) record ID.');
    }
    return `System.abortJob('${id18}');`;
}

export function parseAnonymousApexAbortResult(body) {
    if (!body || typeof body !== 'object') {
        return { ok: false, error: 'Empty response from Tooling API executeAnonymous.' };
    }
    if (body.compiled === false) {
        return { ok: false, error: body.compileProblem || 'Anonymous Apex compile failed.' };
    }
    if (body.success === false) {
        return { ok: false, error: body.exceptionMessage || 'System.abortJob() failed.' };
    }
    return { ok: true, error: '' };
}
