import { LightningElement, api, track } from 'lwc';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import {
    copyTextToClipboard,
    downloadTextFile,
    formatDateTimeForDisplay,
    isValidSalesforceId,
    to18CharId
} from 'c/orgCockpitService';
import {
    DEFAULT_CRITICAL_THRESHOLD,
    DEFAULT_WARN_THRESHOLD,
    buildAbortJobAnonymousApex,
    buildLimitsCsv,
    filterAsyncJobs,
    filterCronJobs,
    filterOrgLimits,
    normalizeAsyncApexJobs,
    normalizeCronTriggers,
    parseAnonymousApexAbortResult,
    parseOrgLimits
} from './orgHealthHelper';

const ASYNC_APEX_JOB_SELECT =
    'SELECT Id, JobType, Status, ApexClassId, ApexClass.Name, MethodName, JobItemsProcessed, TotalJobItems, ' +
    'NumberOfErrors, ExtendedStatus, CreatedDate, CompletedDate, CreatedById, CreatedBy.Name, ParentJobId, ' +
    'LastProcessed, LastProcessedOffset FROM AsyncApexJob';

const ASYNC_APEX_JOB_QUERY = `${ASYNC_APEX_JOB_SELECT} ORDER BY CreatedDate DESC LIMIT 200`;

const WATCHED_JOB_POLL_MS = 15000;
const TERMINAL_ASYNC_STATUSES = new Set(['Completed', 'Failed', 'Aborted']);

const CRON_TRIGGER_QUERY =
    'SELECT Id, CronJobDetailId, CronJobDetail.Name, CronJobDetail.JobType, State, CronExpression, ' +
    'NextFireTime, PreviousFireTime, StartTime, EndTime, TimesTriggered, OwnerId, CreatedById, ' +
    'CreatedBy.Name, TimeZoneSidKey FROM CronTrigger ORDER BY NextFireTime ASC NULLS LAST LIMIT 200';

const LIMIT_CATEGORY_TABS = [
    { key: 'all', label: 'All Categories' },
    { key: 'api', label: 'API & Bulk' },
    { key: 'storage', label: 'Storage' },
    { key: 'async', label: 'Async & Automation' },
    { key: 'email', label: 'Email' },
    { key: 'events', label: 'Events' },
    { key: 'other', label: 'Other' }
];

const ASYNC_JOB_TYPE_CHIPS = [
    { key: 'all', label: 'All Types' },
    { key: 'BatchApex', label: 'BatchApex' },
    { key: 'Queueable', label: 'Queueable' },
    { key: 'Future', label: 'Future' },
    { key: 'ScheduledApex', label: 'ScheduledApex' },
    { key: 'BatchApexWorker', label: 'BatchWorkers' }
];

const ASYNC_STATUS_CHIPS = [
    { key: 'all', label: 'All Statuses' },
    { key: 'active', label: 'Active' },
    { key: 'Holding', label: 'Holding' },
    { key: 'Failed', label: 'Failed' },
    { key: 'Completed', label: 'Completed' },
    { key: 'Aborted', label: 'Aborted' }
];

const CRON_STATE_CHIPS = [
    { key: 'all', label: 'All States' },
    { key: 'WAITING', label: 'WAITING' },
    { key: 'EXECUTING', label: 'EXECUTING' },
    { key: 'ERROR', label: 'ERROR' },
    { key: 'PAUSED', label: 'PAUSED' },
    { key: 'COMPLETE', label: 'COMPLETE' }
];

export default class SfOrgHealth extends LightningElement {
    _bridgeReady = false;
    _isActiveTab = false;
    _initialLoadStarted = false;
    _isDisconnected = false;
    _refreshSeq = 0;
    _pollTimer = null;
    _watchedPollTimer = null;
    _alertedFailedJobIds = new Set();
    _filteredLimitsCache = null;
    _filteredAsyncCache = null;
    _filteredCronCache = null;

    _restRequestFn;

    @api readOnlyMode = false;
    @api displayLocalTime = false;
    @api isProduction = false;
    @api confirmWriteFn;

    @api
    get restRequestFn() {
        return this._restRequestFn;
    }
    set restRequestFn(fn) {
        this._restRequestFn = fn;
        this.maybeInitialLoad();
    }

    @api
    get bridgeReady() {
        return this._bridgeReady;
    }
    set bridgeReady(val) {
        const next = Boolean(val);
        const becameReady = next && !this._bridgeReady;
        this._bridgeReady = next;
        if (becameReady) {
            this.maybeInitialLoad();
            this.syncAutoRefreshTimer();
            this.syncWatchedJobTimer();
        }
    }

    @api
    get isActiveTab() {
        return this._isActiveTab;
    }
    set isActiveTab(val) {
        const next = Boolean(val);
        const changed = next !== this._isActiveTab;
        this._isActiveTab = next;
        if (changed) {
            if (next) {
                this.maybeInitialLoad();
            }
            this.syncAutoRefreshTimer();
        }
    }

    // Sub-section & Global Refresh State
    activeSection = 'limits';
    isLoading = false;
    lastRefreshedLabel = '';
    autoRefreshSeconds = 0;
    abortingJobId = '';

    // Org Limits State
    rawLimits = null;
    limitsError = '';
    warnThreshold = DEFAULT_WARN_THRESHOLD;
    criticalThreshold = DEFAULT_CRITICAL_THRESHOLD;
    limitsSearchTerm = '';
    limitsCategory = 'all';
    limitsAlertsOnly = false;
    limitsSortBy = 'usage';
    @track expandedLimitKeys = [];
    @track limitsData = parseOrgLimits(null);

    // AsyncApexJob State
    rawAsyncRecords = [];
    asyncError = '';
    @track asyncData = normalizeAsyncApexJobs([]);
    asyncSearchTerm = '';
    asyncJobTypeFilter = 'all';
    asyncStatusFilter = 'all';
    asyncErrorsOnly = false;
    hideBatchWorkers = false;
    selectedAsyncJobId = '';
    @track watchedJobIds = [];

    // CronTrigger State
    rawCronRecords = [];
    cronError = '';
    @track cronData = normalizeCronTriggers([]);
    cronSearchTerm = '';
    cronStateFilter = 'all';
    cronScheduledApexOnly = false;
    selectedCronJobId = '';

    // =========================================================================
    // LIFECYCLE & PUBLIC API
    // =========================================================================

    connectedCallback() {
        this._isDisconnected = false;
        this.maybeInitialLoad();
        this.syncAutoRefreshTimer();
    }

    disconnectedCallback() {
        this._isDisconnected = true;
        this.stopAutoRefresh();
        if (this._watchedPollTimer) {
            clearInterval(this._watchedPollTimer);
            this._watchedPollTimer = null;
        }
    }

    @api
    openSection(section = 'limits') {
        if (section === 'limits' || section === 'async' || section === 'scheduled') {
            this.activeSection = section;
        }
        this.maybeInitialLoad();
    }

    @api
    focusAsyncJob(jobId) {
        if (!jobId) return;
        const id18 = isValidSalesforceId(jobId) ? to18CharId(jobId) : String(jobId).trim();
        this.activeSection = 'async';
        this.selectedAsyncJobId = id18;
        this.maybeInitialLoad();
    }

    @api
    getWorkspaceSnapshot() {
        return {
            activeSection: this.activeSection || 'limits',
            autoRefreshSeconds: Number(this.autoRefreshSeconds) || 0,
            warnThreshold: Number(this.warnThreshold) || DEFAULT_WARN_THRESHOLD,
            criticalThreshold: Number(this.criticalThreshold) || DEFAULT_CRITICAL_THRESHOLD,
            limitsSearchTerm: this.limitsSearchTerm || '',
            limitsCategory: this.limitsCategory || 'all',
            limitsAlertsOnly: Boolean(this.limitsAlertsOnly),
            limitsSortBy: this.limitsSortBy || 'usage',
            asyncSearchTerm: this.asyncSearchTerm || '',
            asyncJobTypeFilter: this.asyncJobTypeFilter || 'all',
            asyncStatusFilter: this.asyncStatusFilter || 'all',
            asyncErrorsOnly: Boolean(this.asyncErrorsOnly),
            hideBatchWorkers: Boolean(this.hideBatchWorkers),
            cronSearchTerm: this.cronSearchTerm || '',
            cronStateFilter: this.cronStateFilter || 'all',
            cronScheduledApexOnly: Boolean(this.cronScheduledApexOnly)
        };
    }

    @api
    restoreWorkspaceSnapshot(snapshot) {
        if (!snapshot || typeof snapshot !== 'object') return;
        if (
            snapshot.activeSection === 'limits' ||
            snapshot.activeSection === 'async' ||
            snapshot.activeSection === 'scheduled'
        ) {
            this.activeSection = snapshot.activeSection;
        }
        if (Number.isFinite(Number(snapshot.autoRefreshSeconds)) && Number(snapshot.autoRefreshSeconds) >= 0) {
            this.autoRefreshSeconds = Number(snapshot.autoRefreshSeconds);
        }
        if (Number.isFinite(Number(snapshot.warnThreshold)) && Number(snapshot.warnThreshold) > 0) {
            this.warnThreshold = Number(snapshot.warnThreshold);
        }
        if (Number.isFinite(Number(snapshot.criticalThreshold)) && Number(snapshot.criticalThreshold) > 0) {
            this.criticalThreshold = Number(snapshot.criticalThreshold);
        }
        if (typeof snapshot.limitsSearchTerm === 'string') {
            this.limitsSearchTerm = snapshot.limitsSearchTerm;
        }
        if (typeof snapshot.limitsCategory === 'string' && snapshot.limitsCategory) {
            this.limitsCategory = snapshot.limitsCategory;
        }
        if (typeof snapshot.limitsAlertsOnly === 'boolean') {
            this.limitsAlertsOnly = snapshot.limitsAlertsOnly;
        }
        if (typeof snapshot.limitsSortBy === 'string' && snapshot.limitsSortBy) {
            this.limitsSortBy = snapshot.limitsSortBy;
        }
        if (typeof snapshot.asyncSearchTerm === 'string') {
            this.asyncSearchTerm = snapshot.asyncSearchTerm;
        }
        if (typeof snapshot.asyncJobTypeFilter === 'string' && snapshot.asyncJobTypeFilter) {
            this.asyncJobTypeFilter = snapshot.asyncJobTypeFilter;
        }
        if (typeof snapshot.asyncStatusFilter === 'string' && snapshot.asyncStatusFilter) {
            this.asyncStatusFilter = snapshot.asyncStatusFilter;
        }
        if (typeof snapshot.asyncErrorsOnly === 'boolean') {
            this.asyncErrorsOnly = snapshot.asyncErrorsOnly;
        }
        if (typeof snapshot.hideBatchWorkers === 'boolean') {
            this.hideBatchWorkers = snapshot.hideBatchWorkers;
        }
        if (typeof snapshot.cronSearchTerm === 'string') {
            this.cronSearchTerm = snapshot.cronSearchTerm;
        }
        if (typeof snapshot.cronStateFilter === 'string' && snapshot.cronStateFilter) {
            this.cronStateFilter = snapshot.cronStateFilter;
        }
        if (typeof snapshot.cronScheduledApexOnly === 'boolean') {
            this.cronScheduledApexOnly = snapshot.cronScheduledApexOnly;
        }
        this.syncAutoRefreshTimer();
        this.maybeInitialLoad();
    }

    @api
    stopAutoRefresh() {
        if (this._pollTimer) {
            clearInterval(this._pollTimer);
            this._pollTimer = null;
        }
    }

    @api
    async refreshAll() {
        if (!this._bridgeReady || typeof this.restRequestFn !== 'function') return;
        const seq = ++this._refreshSeq;
        this.isLoading = true;
        this.limitsError = '';
        this.asyncError = '';
        this.cronError = '';

        try {
            const [limitsRes, asyncRes, cronRes] = await Promise.allSettled([
                this.restRequestFn('/limits/'),
                this.restRequestFn(`/query/?q=${encodeURIComponent(ASYNC_APEX_JOB_QUERY)}`),
                this.restRequestFn(`/query/?q=${encodeURIComponent(CRON_TRIGGER_QUERY)}`)
            ]);

            if (this._isDisconnected || seq !== this._refreshSeq) return;

            if (limitsRes.status === 'fulfilled') {
                this.rawLimits = (limitsRes.value && limitsRes.value.body) || {};
                this.recomputeLimits();
            } else {
                this.limitsError =
                    (limitsRes.reason && limitsRes.reason.message) || 'Failed to fetch /limits/ from org.';
            }

            if (asyncRes.status === 'fulfilled') {
                this.rawAsyncRecords = (asyncRes.value && asyncRes.value.body && asyncRes.value.body.records) || [];
                this.recomputeAsyncJobs();
            } else {
                this.asyncError =
                    (asyncRes.reason && asyncRes.reason.message) || 'Failed to query AsyncApexJob records.';
            }

            if (cronRes.status === 'fulfilled') {
                this.rawCronRecords = (cronRes.value && cronRes.value.body && cronRes.value.body.records) || [];
                this.recomputeCronJobs();
            } else {
                this.cronError = (cronRes.reason && cronRes.reason.message) || 'Failed to query CronTrigger records.';
            }

            this.lastRefreshedLabel = new Date().toLocaleTimeString();
            this.emitHealthStatus();
        } finally {
            if (!this._isDisconnected && seq === this._refreshSeq) {
                this.isLoading = false;
            }
        }
    }

    maybeInitialLoad() {
        if (
            this._bridgeReady &&
            this._isActiveTab &&
            typeof this._restRequestFn === 'function' &&
            !this._initialLoadStarted
        ) {
            this._initialLoadStarted = true;
            this.refreshAll();
        }
    }

    syncAutoRefreshTimer() {
        this.stopAutoRefresh();
        if (this._isDisconnected || !this._bridgeReady || !this._isActiveTab || this.autoRefreshSeconds <= 0) {
            return;
        }
        const intervalMs = this.autoRefreshSeconds * 1000;
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        this._pollTimer = setInterval(() => {
            if (!this._isDisconnected && this._isActiveTab && this._bridgeReady && !this.isLoading) {
                this.refreshAll();
            }
        }, intervalMs);
    }

    recomputeLimits() {
        this.limitsData = parseOrgLimits(this.rawLimits, {
            warnThreshold: this.warnThreshold,
            criticalThreshold: this.criticalThreshold
        });
    }

    recomputeAsyncJobs() {
        this.asyncData = normalizeAsyncApexJobs(this.rawAsyncRecords, Date.now());
        const stillExists = this.asyncData.jobs.some((j) => j.id === this.selectedAsyncJobId);
        if (!stillExists) {
            this.selectedAsyncJobId = this.asyncData.jobs.length > 0 ? this.asyncData.jobs[0].id : '';
        }
        this.checkWatchedJobFailures();
    }

    syncWatchedJobTimer() {
        if (this._watchedPollTimer) {
            clearInterval(this._watchedPollTimer);
            this._watchedPollTimer = null;
        }
        if (this._isDisconnected || !this._bridgeReady || this.watchedJobIds.length === 0) {
            return;
        }
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        this._watchedPollTimer = setInterval(() => {
            this.pollWatchedJobs();
        }, WATCHED_JOB_POLL_MS);
    }

    async pollWatchedJobs() {
        if (this._isDisconnected || !this._bridgeReady || typeof this.restRequestFn !== 'function') return;
        const validIds = this.watchedJobIds
            .map((id) => (isValidSalesforceId(id) ? to18CharId(id) : ''))
            .filter(Boolean);
        if (validIds.length === 0) return;

        const idListLiteral = validIds.map((id) => `'${id}'`).join(',');
        const query = `${ASYNC_APEX_JOB_SELECT} WHERE Id IN (${idListLiteral})`;
        try {
            const res = await this.restRequestFn(`/query/?q=${encodeURIComponent(query)}`, 'GET', null, 'json', {
                cancelKey: 'org_health_watched_jobs'
            });
            if (this._isDisconnected) return;
            const updatedRecords = (res && res.body && res.body.records) || [];
            if (updatedRecords.length === 0) return;

            const updatedById = new Map();
            updatedRecords.forEach((rec) => {
                if (rec && rec.Id) {
                    updatedById.set(to18CharId(rec.Id) || rec.Id, rec);
                }
            });

            const merged = [];
            const seen = new Set();
            (this.rawAsyncRecords || []).forEach((rec) => {
                const key = rec && rec.Id ? to18CharId(rec.Id) || rec.Id : '';
                if (key && updatedById.has(key)) {
                    merged.push(updatedById.get(key));
                    seen.add(key);
                } else if (rec) {
                    merged.push(rec);
                    if (key) seen.add(key);
                }
            });
            updatedById.forEach((rec, key) => {
                if (!seen.has(key)) {
                    merged.unshift(rec);
                }
            });

            this.rawAsyncRecords = merged;
            this.recomputeAsyncJobs();
            this.emitHealthStatus();

            const terminalIds = new Set(
                this.asyncData.jobs.filter((j) => TERMINAL_ASYNC_STATUSES.has(j.status)).map((j) => j.id)
            );
            const remaining = this.watchedJobIds.filter((id) => !terminalIds.has(id));
            if (remaining.length !== this.watchedJobIds.length) {
                this.watchedJobIds = remaining;
                this.syncWatchedJobTimer();
            }
        } catch {
            // Ignore transient watched-job background poll errors
        }
    }

    checkWatchedJobFailures() {
        if (!this.watchedJobIds.length) return;
        const watchedSet = new Set(this.watchedJobIds);
        this.asyncData.jobs.forEach((job) => {
            if (!watchedSet.has(job.id) || this._alertedFailedJobIds.has(job.id)) return;
            const isFailure = job.status === 'Failed' || (job.status === 'Completed' && job.numberOfErrors > 0);
            if (!isFailure) return;
            this._alertedFailedJobIds.add(job.id);
            this.dispatchEvent(
                new CustomEvent('watchedjobfailed', {
                    detail: {
                        jobId: job.id,
                        jobType: job.jobType,
                        className: job.displayTitle,
                        status: job.status,
                        extendedStatus: job.extendedStatus || '',
                        numberOfErrors: job.numberOfErrors || 0
                    }
                })
            );
        });
    }

    recomputeCronJobs() {
        this.cronData = normalizeCronTriggers(this.rawCronRecords);
        const stillExists = this.cronData.jobs.some((j) => j.id === this.selectedCronJobId);
        if (!stillExists) {
            this.selectedCronJobId = this.cronData.jobs.length > 0 ? this.cronData.jobs[0].id : '';
        }
    }

    emitHealthStatus() {
        const limSum = this.limitsData.summary;
        const asyncSum = this.asyncData.summary;
        let healthStatus = limSum.healthStatus;
        if (healthStatus === 'healthy' && asyncSum.failedCount > 0) {
            healthStatus = 'warning';
        }
        this.dispatchEvent(
            new CustomEvent('healthstatuschange', {
                detail: {
                    warningCount: limSum.warningCount,
                    criticalCount: limSum.criticalCount,
                    alertCount: limSum.alertCount,
                    activeAsyncCount: asyncSum.activeCount,
                    failedAsyncCount: asyncSum.failedCount,
                    healthStatus
                }
            })
        );
    }

    // =========================================================================
    // TOP BAR, KPI STRIP & SUB-NAVIGATION GETTERS
    // =========================================================================

    get isSectionLimits() {
        return this.activeSection === 'limits';
    }
    get isSectionAsync() {
        return this.activeSection === 'async';
    }
    get isSectionScheduled() {
        return this.activeSection === 'scheduled';
    }

    get limitsExportMenuItems() {
        return [
            { id: 'export-csv', label: 'Export CSV', iconName: 'utility:table' },
            { id: 'export-json', label: 'Export JSON', iconName: 'utility:download' }
        ];
    }

    handleLimitsExportMenuSelect(event) {
        const actionId = event.detail?.id;
        if (actionId === 'export-csv') {
            this.handleExportLimitsCsv();
        } else if (actionId === 'export-json') {
            this.handleExportLimitsJson();
        }
    }

    get sectionLimitsTabClass() {
        return `oc-seg-item ${this.isSectionLimits ? 'active' : ''}`;
    }
    get sectionAsyncTabClass() {
        return `oc-seg-item ${this.isSectionAsync ? 'active' : ''}`;
    }
    get sectionScheduledTabClass() {
        return `oc-seg-item ${this.isSectionScheduled ? 'active' : ''}`;
    }

    get limitsTabLabel() {
        return `Org Limits (${this.limitsData.summary.totalLimits})`;
    }
    get asyncTabLabel() {
        return `Async Apex Jobs (${this.asyncData.summary.total})`;
    }
    get watchedJobsCount() {
        return this.watchedJobIds.length;
    }
    get hasWatchedJobs() {
        return this.watchedJobIds.length > 0;
    }
    get watchedJobsBadgeLabel() {
        return `${this.watchedJobIds.length} watched`;
    }
    get scheduledTabLabel() {
        return `Scheduled Jobs (${this.cronData.summary.total})`;
    }

    get autoRefreshOptions() {
        const opts = [
            { value: '0', label: 'Auto-Refresh: Off' },
            { value: '5', label: 'Every 5s' },
            { value: '15', label: 'Every 15s' },
            { value: '30', label: 'Every 30s' },
            { value: '60', label: 'Every 60s' }
        ];
        const current = String(this.autoRefreshSeconds);
        return opts.map((o) => ({ ...o, selected: o.value === current }));
    }

    get overallHealthLabel() {
        const status = this.limitsData.summary.healthStatus;
        if (status === 'critical') return 'CRITICAL';
        if (status === 'warning' || this.asyncData.summary.failedCount > 0) return 'ATTENTION';
        return 'HEALTHY';
    }

    get overallHealthPillClass() {
        const status = this.limitsData.summary.healthStatus;
        if (status === 'critical') return 'kpi-pill kpi-danger';
        if (status === 'warning' || this.asyncData.summary.failedCount > 0) return 'kpi-pill kpi-warn';
        return 'kpi-pill kpi-good';
    }

    get flexQueueLabel() {
        return `${this.asyncData.summary.holdingCount} / 100`;
    }

    get flexQueuePillClass() {
        const holding = this.asyncData.summary.holdingCount;
        if (holding >= 90) return 'kpi-pill kpi-danger';
        if (holding >= 75) return 'kpi-pill kpi-warn';
        return 'kpi-pill';
    }

    get failedJobsPillClass() {
        return this.asyncData.summary.failedCount > 0 ? 'kpi-pill kpi-danger' : 'kpi-pill';
    }

    get limitAlertsPillClass() {
        if (this.limitsData.summary.criticalCount > 0) return 'kpi-pill kpi-danger';
        if (this.limitsData.summary.warningCount > 0) return 'kpi-pill kpi-warn';
        return 'kpi-pill';
    }

    get hasLimitAlerts() {
        return this.limitsData.summary.alertCount > 0;
    }

    get limitAlertBannerClass() {
        return this.limitsData.summary.criticalCount > 0 ? 'error-banner' : 'warn-banner';
    }

    get limitAlertHeadline() {
        const { criticalCount, warningCount } = this.limitsData.summary;
        const parts = [];
        if (criticalCount > 0) parts.push(`${criticalCount} Critical (>= ${this.criticalThreshold}%)`);
        if (warningCount > 0) parts.push(`${warningCount} Warning (>= ${this.warnThreshold}%)`);
        return `Org Limit Threshold Alert: ${parts.join(', ')}`;
    }

    get topAlertLimits() {
        return this.limitsData.alertLimits.slice(0, 8);
    }

    handleSwitchSection(event) {
        const section = event.currentTarget.dataset.section;
        if (section) {
            this.activeSection = section;
        }
    }

    handleRefreshNow() {
        this.refreshAll();
    }

    handleAutoRefreshChange(event) {
        const secs = Number(event.target.value || 0);
        this.autoRefreshSeconds = Number.isFinite(secs) && secs >= 0 ? secs : 0;
        this.syncAutoRefreshTimer();
    }

    handleViewAlertingLimits() {
        this.activeSection = 'limits';
        this.limitsAlertsOnly = true;
        this.limitsCategory = 'all';
        this.limitsSearchTerm = '';
    }

    // =========================================================================
    // SECTION 1: ORG LIMITS DASHBOARD
    // =========================================================================

    decorateLimitItem(item, expandedSet = null) {
        const isExpanded = expandedSet ? expandedSet.has(item.apiName) : this.expandedLimitKeys.includes(item.apiName);
        return {
            ...item,
            isExpanded,
            subLimitToggleLabel: isExpanded
                ? `Hide Breakdown (${item.subLimits.length})`
                : `Breakdown (${item.subLimits.length})`
        };
    }

    get featuredLimitsView() {
        const expandedSet = new Set(this.expandedLimitKeys);
        return this.limitsData.featuredLimits.map((item) => this.decorateLimitItem(item, expandedSet));
    }

    get hasFeaturedLimits() {
        return this.featuredLimitsView.length > 0;
    }

    get limitCategoryChips() {
        return LIMIT_CATEGORY_TABS.map((cat) => ({
            ...cat,
            chipClass: `filter-chip ${this.limitsCategory === cat.key ? 'active' : ''}`
        }));
    }

    get alertsOnlyChipClass() {
        return `filter-chip ${this.limitsAlertsOnly ? 'active' : ''}`;
    }

    get limitSortOptions() {
        return [
            { value: 'usage', label: 'Sort: Highest Usage %', selected: this.limitsSortBy === 'usage' },
            { value: 'name', label: 'Sort: API Name (A–Z)', selected: this.limitsSortBy === 'name' }
        ];
    }

    get filteredAllLimits() {
        const cache = this._filteredLimitsCache;
        if (
            cache &&
            cache.limitsData === this.limitsData &&
            cache.limitsSearchTerm === this.limitsSearchTerm &&
            cache.limitsCategory === this.limitsCategory &&
            cache.limitsAlertsOnly === this.limitsAlertsOnly &&
            cache.limitsSortBy === this.limitsSortBy &&
            cache.expandedLimitKeys === this.expandedLimitKeys
        ) {
            return cache.result;
        }
        const expandedSet = new Set(this.expandedLimitKeys);
        const result = filterOrgLimits(this.limitsData.allLimits, {
            searchTerm: this.limitsSearchTerm,
            category: this.limitsCategory,
            alertsOnly: this.limitsAlertsOnly,
            sortBy: this.limitsSortBy
        }).map((item) => this.decorateLimitItem(item, expandedSet));
        this._filteredLimitsCache = {
            limitsData: this.limitsData,
            limitsSearchTerm: this.limitsSearchTerm,
            limitsCategory: this.limitsCategory,
            limitsAlertsOnly: this.limitsAlertsOnly,
            limitsSortBy: this.limitsSortBy,
            expandedLimitKeys: this.expandedLimitKeys,
            result
        };
        return result;
    }

    get hasFilteredLimits() {
        return this.filteredAllLimits.length > 0;
    }

    get limitsCountSummary() {
        return `${this.filteredAllLimits.length} of ${this.limitsData.allLimits.length} limits`;
    }

    handleWarnThresholdChange(event) {
        const val = Number(event.target.value);
        if (!Number.isFinite(val)) return;
        const clamped = Math.min(99, Math.max(1, Math.round(val)));
        this.warnThreshold = clamped;
        if (this.criticalThreshold < clamped) {
            this.criticalThreshold = clamped;
        }
        this.recomputeLimits();
        this.emitHealthStatus();
    }

    handleCriticalThresholdChange(event) {
        const val = Number(event.target.value);
        if (!Number.isFinite(val)) return;
        const clamped = Math.min(100, Math.max(this.warnThreshold, Math.round(val)));
        this.criticalThreshold = clamped;
        this.recomputeLimits();
        this.emitHealthStatus();
    }

    handleLimitsSearchChange(event) {
        this.limitsSearchTerm = event.target.value || '';
    }

    handleSelectLimitCategory(event) {
        const cat = event.currentTarget.dataset.category;
        if (cat) {
            this.limitsCategory = cat;
        }
    }

    handleToggleLimitsAlertsOnly() {
        this.limitsAlertsOnly = !this.limitsAlertsOnly;
    }

    handleLimitsSortChange(event) {
        this.limitsSortBy = event.target.value || 'usage';
    }

    handleToggleSubLimits(event) {
        const key = event.currentTarget.dataset.limit;
        if (!key) return;
        if (this.expandedLimitKeys.includes(key)) {
            this.expandedLimitKeys = this.expandedLimitKeys.filter((k) => k !== key);
        } else {
            this.expandedLimitKeys = [...this.expandedLimitKeys, key];
        }
    }

    handleExportLimitsCsv() {
        const list = this.filteredAllLimits;
        if (list.length === 0) {
            this.showToast('Nothing to Export', 'No matching org limits to export.', 'warning');
            return;
        }
        const csv = buildLimitsCsv(list);
        const res = downloadTextFile('sf_org_limits.csv', csv);
        if (res.ok) {
            this.showToast('Export Started', `Exported ${list.length} org limit(s) to CSV.`, 'success');
        } else {
            this.showToast('Export Failed', res.error || 'Could not export CSV.', 'error');
        }
    }

    handleExportLimitsJson() {
        if (!this.rawLimits) {
            this.showToast('Nothing to Export', 'Org limits have not been loaded yet.', 'warning');
            return;
        }
        const res = downloadTextFile('sf_org_limits.json', JSON.stringify(this.rawLimits, null, 2));
        if (res.ok) {
            this.showToast('Export Started', 'Exported raw /limits/ JSON snapshot.', 'success');
        } else {
            this.showToast('Export Failed', res.error || 'Could not export JSON.', 'error');
        }
    }

    // =========================================================================
    // SECTION 2: ASYNC APEX QUEUE MONITOR
    // =========================================================================

    get asyncJobTypeChips() {
        return ASYNC_JOB_TYPE_CHIPS.map((c) => ({
            ...c,
            chipClass: `filter-chip ${this.asyncJobTypeFilter === c.key ? 'active' : ''}`
        }));
    }

    get asyncStatusChips() {
        return ASYNC_STATUS_CHIPS.map((c) => ({
            ...c,
            chipClass: `filter-chip ${this.asyncStatusFilter === c.key ? 'active' : ''}`
        }));
    }

    get asyncErrorsOnlyChipClass() {
        return `filter-chip ${this.asyncErrorsOnly ? 'active' : ''}`;
    }

    get hideBatchWorkersChipClass() {
        return `filter-chip ${this.hideBatchWorkers ? 'active' : ''}`;
    }

    get filteredAsyncJobs() {
        const abortLocked = this.readOnlyMode || Boolean(this.abortingJobId);
        const watchedKey = this.watchedJobIds.join(',');
        const cache = this._filteredAsyncCache;
        if (
            cache &&
            cache.asyncData === this.asyncData &&
            cache.asyncSearchTerm === this.asyncSearchTerm &&
            cache.asyncJobTypeFilter === this.asyncJobTypeFilter &&
            cache.asyncStatusFilter === this.asyncStatusFilter &&
            cache.asyncErrorsOnly === this.asyncErrorsOnly &&
            cache.hideBatchWorkers === this.hideBatchWorkers &&
            cache.selectedAsyncJobId === this.selectedAsyncJobId &&
            cache.abortLocked === abortLocked &&
            cache.watchedKey === watchedKey &&
            cache.displayLocalTime === this.displayLocalTime
        ) {
            return cache.result;
        }
        const watchedSet = new Set(this.watchedJobIds);
        const result = filterAsyncJobs(this.asyncData.jobs, {
            searchTerm: this.asyncSearchTerm,
            jobType: this.asyncJobTypeFilter,
            status: this.asyncStatusFilter,
            errorsOnly: this.asyncErrorsOnly,
            hideBatchWorkers: this.hideBatchWorkers
        }).map((job) => {
            const isWatched = watchedSet.has(job.id);
            return {
                ...job,
                formattedCreated: job.createdDate
                    ? formatDateTimeForDisplay(job.createdDate, this.displayLocalTime, { fallbackFormat: 'utc' })
                    : '—',
                formattedCompleted: job.completedDate
                    ? formatDateTimeForDisplay(job.completedDate, this.displayLocalTime, { fallbackFormat: 'utc' })
                    : '—',
                rowClass: `health-row ${job.id === this.selectedAsyncJobId ? 'selected' : ''}`,
                abortDisabled: abortLocked,
                isWatched,
                canWatch: job.isActive || job.isHolding || isWatched,
                watchLabel: isWatched ? 'Watching' : 'Watch',
                watchBtnClass: `icon-btn watch-btn ${isWatched ? 'active' : ''}`,
                watchTitle: isWatched
                    ? 'Stop watching this job for background failure alerts'
                    : 'Watch this job in the background and alert on failure'
            };
        });
        this._filteredAsyncCache = {
            asyncData: this.asyncData,
            asyncSearchTerm: this.asyncSearchTerm,
            asyncJobTypeFilter: this.asyncJobTypeFilter,
            asyncStatusFilter: this.asyncStatusFilter,
            asyncErrorsOnly: this.asyncErrorsOnly,
            hideBatchWorkers: this.hideBatchWorkers,
            selectedAsyncJobId: this.selectedAsyncJobId,
            abortLocked,
            watchedKey,
            displayLocalTime: this.displayLocalTime,
            result
        };
        return result;
    }

    get hasFilteredAsyncJobs() {
        return this.filteredAsyncJobs.length > 0;
    }

    get asyncCountSummary() {
        return `${this.filteredAsyncJobs.length} of ${this.asyncData.jobs.length} jobs`;
    }

    get selectedAsyncJob() {
        if (!this.selectedAsyncJobId) return null;
        const job = this.asyncData.jobs.find((j) => j.id === this.selectedAsyncJobId);
        if (!job) return null;
        const isWatched = this.watchedJobIds.includes(job.id);
        return {
            ...job,
            isWatched,
            canWatch: job.isActive || job.isHolding || isWatched,
            watchLabel: isWatched ? 'Watching' : 'Watch',
            watchBtnClass: `icon-btn watch-btn ${isWatched ? 'active' : ''}`
        };
    }

    get hasSelectedAsyncJob() {
        return Boolean(this.selectedAsyncJob);
    }

    get isSelectedAsyncAbortDisabled() {
        return (
            !this.selectedAsyncJob ||
            !this.selectedAsyncJob.canAbort ||
            this.readOnlyMode ||
            Boolean(this.abortingJobId)
        );
    }

    handleAsyncSearchChange(event) {
        this.asyncSearchTerm = event.target.value || '';
    }

    handleSelectAsyncJobType(event) {
        const key = event.currentTarget.dataset.jobtype;
        if (key) {
            this.asyncJobTypeFilter = key;
        }
    }

    handleSelectAsyncStatus(event) {
        const key = event.currentTarget.dataset.status;
        if (key) {
            this.asyncStatusFilter = key;
        }
    }

    handleToggleAsyncErrorsOnly() {
        this.asyncErrorsOnly = !this.asyncErrorsOnly;
    }

    handleToggleHideBatchWorkers() {
        this.hideBatchWorkers = !this.hideBatchWorkers;
    }

    handleSelectAsyncRow(event) {
        const jobId = event.currentTarget.dataset.id;
        if (jobId) {
            this.selectedAsyncJobId = jobId;
        }
    }

    handleToggleWatchJob(event) {
        event.stopPropagation();
        const rawId = event.currentTarget.dataset.id || (this.selectedAsyncJob && this.selectedAsyncJob.id);
        if (!rawId) return;
        const jobId = isValidSalesforceId(rawId) ? to18CharId(rawId) : String(rawId).trim();
        if (this.watchedJobIds.includes(jobId)) {
            this.watchedJobIds = this.watchedJobIds.filter((id) => id !== jobId);
        } else {
            this._alertedFailedJobIds.delete(jobId);
            this.watchedJobIds = [...this.watchedJobIds, jobId];
        }
        this.syncWatchedJobTimer();
    }

    handleCopyTextValue(event) {
        event.stopPropagation();
        const text = event.currentTarget.dataset.copy;
        if (!text) return;
        copyTextToClipboard(text).then(() => {
            this.showToast('Copied', 'Copied to clipboard.', 'success');
        });
    }

    handleInspectRecordId(event) {
        event.stopPropagation();
        const recordId = event.currentTarget.dataset.recordId;
        if (!recordId) return;
        this.dispatchEvent(new CustomEvent('inspectrecord', { detail: { recordId } }));
    }

    handleQueryClassJobsInSoql() {
        const job = this.selectedAsyncJob;
        if (!job || !job.apexClassId) return;
        const q =
            'SELECT Id, JobType, Status, JobItemsProcessed, TotalJobItems, NumberOfErrors, ExtendedStatus, CreatedDate, CompletedDate ' +
            `FROM AsyncApexJob WHERE ApexClassId = '${job.apexClassId}' ORDER BY CreatedDate DESC LIMIT 50`;
        this.dispatchEvent(new CustomEvent('openquery', { detail: { query: q } }));
    }

    async handleAbortAsyncJob(event) {
        event.stopPropagation();
        const jobId = event.currentTarget.dataset.id || (this.selectedAsyncJob && this.selectedAsyncJob.id);
        if (!jobId) return;
        const job = this.asyncData.jobs.find((j) => j.id === jobId);
        const label = job ? `${job.jobType}: ${job.displayTitle}` : `AsyncApexJob ${jobId}`;
        await this.executeAbortJob(jobId, label);
    }

    // =========================================================================
    // SECTION 3: SCHEDULED JOBS (CRONTRIGGER / CRONJOBDETAIL)
    // =========================================================================

    get cronStateChips() {
        return CRON_STATE_CHIPS.map((c) => ({
            ...c,
            chipClass: `filter-chip ${this.cronStateFilter === c.key ? 'active' : ''}`
        }));
    }

    get scheduledApexOnlyChipClass() {
        return `filter-chip ${this.cronScheduledApexOnly ? 'active' : ''}`;
    }

    get filteredCronJobs() {
        const abortLocked = this.readOnlyMode || Boolean(this.abortingJobId);
        const cache = this._filteredCronCache;
        if (
            cache &&
            cache.cronData === this.cronData &&
            cache.cronSearchTerm === this.cronSearchTerm &&
            cache.cronStateFilter === this.cronStateFilter &&
            cache.cronScheduledApexOnly === this.cronScheduledApexOnly &&
            cache.selectedCronJobId === this.selectedCronJobId &&
            cache.abortLocked === abortLocked &&
            cache.displayLocalTime === this.displayLocalTime
        ) {
            return cache.result;
        }
        const result = filterCronJobs(this.cronData.jobs, {
            searchTerm: this.cronSearchTerm,
            state: this.cronStateFilter,
            scheduledApexOnly: this.cronScheduledApexOnly
        }).map((job) => ({
            ...job,
            formattedNextFire: job.nextFireTime
                ? formatDateTimeForDisplay(job.nextFireTime, this.displayLocalTime, { fallbackFormat: 'utc' })
                : '—',
            formattedPrevFire: job.previousFireTime
                ? formatDateTimeForDisplay(job.previousFireTime, this.displayLocalTime, { fallbackFormat: 'utc' })
                : '—',
            formattedStartTime: job.startTime
                ? formatDateTimeForDisplay(job.startTime, this.displayLocalTime, { fallbackFormat: 'utc' })
                : '—',
            formattedEndTime: job.endTime
                ? formatDateTimeForDisplay(job.endTime, this.displayLocalTime, { fallbackFormat: 'utc' })
                : '—',
            rowClass: `health-row ${job.id === this.selectedCronJobId ? 'selected' : ''}`,
            abortDisabled: abortLocked
        }));
        this._filteredCronCache = {
            cronData: this.cronData,
            cronSearchTerm: this.cronSearchTerm,
            cronStateFilter: this.cronStateFilter,
            cronScheduledApexOnly: this.cronScheduledApexOnly,
            selectedCronJobId: this.selectedCronJobId,
            abortLocked,
            displayLocalTime: this.displayLocalTime,
            result
        };
        return result;
    }

    get hasFilteredCronJobs() {
        return this.filteredCronJobs.length > 0;
    }

    get cronCountSummary() {
        return `${this.filteredCronJobs.length} of ${this.cronData.jobs.length} scheduled jobs`;
    }

    get selectedCronJob() {
        if (!this.selectedCronJobId) return null;
        return this.cronData.jobs.find((j) => j.id === this.selectedCronJobId) || null;
    }

    get hasSelectedCronJob() {
        return Boolean(this.selectedCronJob);
    }

    get isSelectedCronAbortDisabled() {
        return (
            !this.selectedCronJob || !this.selectedCronJob.canAbort || this.readOnlyMode || Boolean(this.abortingJobId)
        );
    }

    handleCronSearchChange(event) {
        this.cronSearchTerm = event.target.value || '';
    }

    handleSelectCronState(event) {
        const key = event.currentTarget.dataset.state;
        if (key) {
            this.cronStateFilter = key;
        }
    }

    handleToggleScheduledApexOnly() {
        this.cronScheduledApexOnly = !this.cronScheduledApexOnly;
    }

    handleSelectCronRow(event) {
        const jobId = event.currentTarget.dataset.id;
        if (jobId) {
            this.selectedCronJobId = jobId;
        }
    }

    async handleAbortCronJob(event) {
        event.stopPropagation();
        const jobId = event.currentTarget.dataset.id || (this.selectedCronJob && this.selectedCronJob.id);
        if (!jobId) return;
        const job = this.cronData.jobs.find((j) => j.id === jobId);
        const label = job ? `Scheduled Job: ${job.jobName}` : `CronTrigger ${jobId}`;
        await this.executeAbortJob(jobId, label);
    }

    // =========================================================================
    // SHARED JOB ABORT EXECUTION (TOOLING API System.abortJob)
    // =========================================================================

    async executeAbortJob(jobId, objectLabel) {
        if (this.readOnlyMode) {
            this.showToast(
                'Safe Mode Active',
                'Unlock Read-Only Safe Mode in the header before aborting jobs.',
                'warning'
            );
            return;
        }
        if (typeof this.restRequestFn !== 'function') return;

        let apexBody = '';
        try {
            apexBody = buildAbortJobAnonymousApex(jobId);
        } catch (err) {
            this.showToast('Invalid Job ID', err.message || String(err), 'error');
            return;
        }

        if (typeof this.confirmWriteFn === 'function') {
            const allowed = await this.confirmWriteFn({
                operationType: 'job_abort',
                objectName: objectLabel,
                recordCount: 1,
                recordId: jobId
            });
            if (!allowed) return;
        }

        this.abortingJobId = jobId;
        try {
            const res = await this.restRequestFn(
                `/tooling/executeAnonymous/?anonymousBody=${encodeURIComponent(apexBody)}`,
                'GET'
            );
            const parsed = parseAnonymousApexAbortResult(res && res.body);
            if (!parsed.ok) {
                throw new Error(parsed.error);
            }
            this.showToast('Job Aborted', `Aborted ${objectLabel} (${jobId}).`, 'success');
            await this.refreshAll();
        } catch (err) {
            const msg = err.message || String(err);
            this.showToast('Abort Failed', msg, 'error');
        } finally {
            this.abortingJobId = '';
        }
    }

    showToast(title, message, variant = 'info') {
        this.dispatchEvent(new ShowToastEvent({ title, message, variant }));
    }
}
