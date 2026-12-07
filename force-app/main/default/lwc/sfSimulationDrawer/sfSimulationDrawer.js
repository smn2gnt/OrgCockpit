import { LightningElement, api, track } from 'lwc';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import { downloadTextFile, isValidSalesforceId } from 'c/orgCockpitService';
import {
    buildLimitGauges,
    buildSimulationDiffCsv,
    filterDiffRows,
    formatChangeSource,
    formatRelatedRecordSummary
} from 'c/sfSimulationService';

export default class SfSimulationDrawer extends LightningElement {
    @api simulationResult = null;
    @api logAnalysis = null;
    @api capturedLog = null;
    @api logCaptureWarning = '';
    @api isLoading = false;
    @api isLoadingRelated = false;
    @api pendingRelatedTargets = [];
    @api errorMessage = '';
    @api title = 'Transaction Dry-Run Simulation';
    @api mode = 'single';
    @api showProceedButton = false;
    @api proceedLabel = 'Proceed with Real Save';
    @api proceedDisabled = false;

    @track activeSubTab = 'diff';
    @track diffFilterMode = 'changed';
    @track diffCustomOnly = false;
    @track diffSearchTerm = '';
    @track batchRowFilter = 'ALL';
    @track expandedRowKeys = {};

    get hasSimulationResult() {
        return !this.isLoading && Boolean(this.simulationResult);
    }

    get isBatchMode() {
        if (this.mode === 'batch') return true;
        const rows = this.simulationResult?.rows;
        return Array.isArray(rows) && rows.length > 1;
    }

    get isSingleMode() {
        return !this.isBatchMode;
    }

    get isSubTabDiff() {
        return this.activeSubTab !== 'log' || !this.hasLogAnalysis;
    }

    get isSubTabLog() {
        return this.activeSubTab === 'log' && this.hasLogAnalysis;
    }

    get subTabDiffClass() {
        return `filter-chip ${this.isSubTabDiff ? 'active' : ''}`;
    }

    get subTabLogClass() {
        return `filter-chip ${this.isSubTabLog ? 'active' : ''}`;
    }

    get hasLogAnalysis() {
        return Boolean(this.logAnalysis && this.logAnalysis.hasLog);
    }

    get hasCapturedLogBody() {
        return Boolean(this.capturedLog && this.capturedLog.rawBody);
    }

    get operationLabel() {
        const op = String(this.simulationResult?.operation || '').toUpperCase();
        const obj = this.simulationResult?.objectApiName || '';
        return op && obj ? `${op} • ${obj}` : op || obj;
    }

    get durationLabel() {
        const ms = this.simulationResult?.durationMs;
        return Number.isFinite(Number(ms)) ? `${ms} ms` : '';
    }

    get summary() {
        return (
            this.simulationResult?.summary || {
                total: 0,
                succeeded: 0,
                failed: 0,
                changedRecordCount: 0,
                totalFieldChanges: 0,
                automationChanges: 0,
                formulaChanges: 0,
                relatedRecordsAffected: 0
            }
        );
    }

    get sideEffectWarnings() {
        const list = Array.isArray(this.simulationResult?.sideEffectWarnings)
            ? this.simulationResult.sideEffectWarnings
            : [];
        return list.map((w, idx) => ({
            id: `warn_${idx}`,
            severity: w.severity || 'advisory',
            bannerClass:
                w.severity === 'critical' ? 'error-banner slds-m-bottom_x-small' : 'warn-banner slds-m-bottom_x-small',
            message: w.message
        }));
    }

    get limitMetrics() {
        return buildLimitGauges(this.simulationResult?.limits || {});
    }

    get limitGauges() {
        return this.limitMetrics.gauges;
    }

    get extraTelemetry() {
        return this.limitMetrics.extraTelemetry;
    }

    get hasExtraTelemetry() {
        return this.extraTelemetry.length > 0;
    }

    get affectedRelatedRecords() {
        const list = Array.isArray(this.simulationResult?.affectedRelatedRecords)
            ? this.simulationResult.affectedRelatedRecords
            : [];
        return list.map((rec, idx) => {
            const action = rec.action || 'Updated';
            let actionBadgeClass = 'type-badge warn';
            if (action === 'Inserted') {
                actionBadgeClass = 'type-badge good';
            } else if (action === 'Deleted') {
                actionBadgeClass = 'type-badge error';
            }
            const fieldSummaries = formatRelatedRecordSummary(rec);
            const displayName = rec.displayName || rec.recordName || rec.recordId || '(New Record)';
            const recordLabel =
                rec.recordId && displayName !== rec.recordId ? `${displayName} (${rec.recordId})` : displayName;
            return {
                ...rec,
                rowKey: `${rec.objectApiName || 'obj'}_${rec.recordId || idx}_${action}_${idx}`,
                action,
                actionBadgeClass,
                isClickableId: !rec.isNewRecord && isValidSalesforceId(rec.recordId),
                displayName,
                recordLabel,
                sourceText: rec.source || 'Cascading DML',
                fieldSummaries,
                hasFieldSummaries: fieldSummaries.length > 0
            };
        });
    }

    get relatedRecordsAffectedCount() {
        return this.affectedRelatedRecords.length;
    }

    get hasRelatedRecordsAffected() {
        return this.affectedRelatedRecords.length > 0;
    }

    get hasPendingRelatedTargets() {
        return (
            !this.isLoadingRelated && Array.isArray(this.pendingRelatedTargets) && this.pendingRelatedTargets.length > 0
        );
    }

    get pendingRelatedTargetsLabel() {
        if (!Array.isArray(this.pendingRelatedTargets) || this.pendingRelatedTargets.length === 0) {
            return 'Inspect Affected Related Records';
        }
        const names = this.pendingRelatedTargets.map((t) => t.objectApiName).join(', ');
        return `Inspect Affected Related Records (${names})`;
    }

    get parentRollupDiffs() {
        const list = Array.isArray(this.simulationResult?.parentRollupDiffs)
            ? this.simulationResult.parentRollupDiffs
            : [];
        return list.map((pr, idx) => ({
            ...pr,
            key: `${pr.parentId || idx}_${pr.fieldApiName || idx}`
        }));
    }

    get hasParentRollupDiffs() {
        return this.parentRollupDiffs.length > 0;
    }

    get unhandledException() {
        return this.simulationResult?.unhandledException || '';
    }

    get singleRow() {
        const rows = this.simulationResult?.rows;
        return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
    }

    get singleRowErrors() {
        const errs = this.singleRow?.errors;
        return Array.isArray(errs)
            ? errs.map((e, idx) => ({
                  id: `serr_${idx}`,
                  statusCode: e.statusCode || 'ERROR',
                  message: e.message || 'Save failed',
                  fieldsText: Array.isArray(e.fields) && e.fields.length ? e.fields.join(', ') : ''
              }))
            : [];
    }

    get hasSingleRowErrors() {
        return this.singleRowErrors.length > 0;
    }

    decorateDiffRow(d, idx) {
        const srcMeta = formatChangeSource(d.changeSource);
        return {
            ...d,
            rowKey: `${d.apiName}_${idx}`,
            sourceLabel: srcMeta.label,
            sourceBadgeClass: srcMeta.badgeClass,
            rowClass: d.changed ? 'sim-diff-changed' : '',
            beforeDisplay: d.beforeValue === null || d.beforeValue === undefined ? '(null)' : String(d.beforeValue),
            afterDisplay: d.afterValue === null || d.afterValue === undefined ? '(null)' : String(d.afterValue),
            attributedDisplay: d.attributedTo || '—'
        };
    }

    get singleFilteredDiffs() {
        const diffs = this.singleRow?.diffs || [];
        return filterDiffRows(diffs, {
            filterMode: this.diffFilterMode,
            customOnly: this.diffCustomOnly,
            searchTerm: this.diffSearchTerm
        }).map((d, idx) => this.decorateDiffRow(d, idx));
    }

    get hasSingleFilteredDiffs() {
        return this.singleFilteredDiffs.length > 0;
    }

    get batchRows() {
        const rows = Array.isArray(this.simulationResult?.rows) ? this.simulationResult.rows : [];
        const q = String(this.diffSearchTerm || '')
            .trim()
            .toLowerCase();

        return rows
            .filter((r) => {
                if (this.batchRowFilter === 'SUCCEEDED' && !r.success) return false;
                if (this.batchRowFilter === 'FAILED' && r.success) return false;
                if (
                    this.batchRowFilter === 'SIDE_EFFECTS' &&
                    !(Number(r.automationChangeCount || 0) > 0 || Number(r.formulaChangeCount || 0) > 0)
                ) {
                    return false;
                }
                if (!q) return true;
                const errStr = (r.errors || []).map((e) => e.message).join(' ');
                const diffStr = (r.diffs || []).map((d) => `${d.apiName} ${d.attributedTo || ''}`).join(' ');
                return `${r.rowNumber} ${r.recordId || ''} ${r.action || ''} ${errStr} ${diffStr}`
                    .toLowerCase()
                    .includes(q);
            })
            .map((r) => {
                const key = `row_${r.rowNumber}_${r.recordId || 'new'}`;
                const isExpanded = Boolean(this.expandedRowKeys[key]);
                const filteredDiffs = isExpanded
                    ? filterDiffRows(r.diffs || [], {
                          filterMode: this.diffFilterMode,
                          customOnly: this.diffCustomOnly,
                          searchTerm: ''
                      }).map((d, idx) => this.decorateDiffRow(d, idx))
                    : [];
                const errorText = (r.errors || [])
                    .map((e) => (e.statusCode ? `[${e.statusCode}] ` : '') + (e.message || ''))
                    .join(' | ');
                return {
                    ...r,
                    rowKey: key,
                    expandedRowKey: `${key}_exp`,
                    statusLabel: r.success ? 'Succeeded' : 'Failed',
                    statusBadgeClass: r.success ? 'type-badge good' : 'type-badge error',
                    hasValidId: isValidSalesforceId(r.recordId),
                    errorText,
                    sideEffectsCount: Number(r.automationChangeCount || 0) + Number(r.formulaChangeCount || 0),
                    isExpanded,
                    expandLabel: isExpanded ? 'Hide Diff' : `Diff (${r.changeCount || 0})`,
                    filteredDiffs,
                    hasFilteredDiffs: filteredDiffs.length > 0
                };
            });
    }

    get chipDiffChangedClass() {
        return `filter-chip ${this.diffFilterMode === 'changed' ? 'active' : ''}`;
    }
    get chipDiffAutomationClass() {
        return `filter-chip ${this.diffFilterMode === 'automation' ? 'active' : ''}`;
    }
    get chipDiffAllClass() {
        return `filter-chip ${this.diffFilterMode === 'all' ? 'active' : ''}`;
    }
    get chipDiffCustomClass() {
        return `filter-chip ${this.diffCustomOnly ? 'active' : ''}`;
    }

    get chipBatchAllClass() {
        return `filter-chip ${this.batchRowFilter === 'ALL' ? 'active' : ''}`;
    }
    get chipBatchSucceededClass() {
        return `filter-chip ${this.batchRowFilter === 'SUCCEEDED' ? 'active' : ''}`;
    }
    get chipBatchFailedClass() {
        return `filter-chip danger ${this.batchRowFilter === 'FAILED' ? 'active' : ''}`;
    }
    get chipBatchSideEffectsClass() {
        return `filter-chip ${this.batchRowFilter === 'SIDE_EFFECTS' ? 'active' : ''}`;
    }

    get logSummary() {
        return this.logAnalysis?.summary || {};
    }

    get logExecutionSteps() {
        return this.logAnalysis?.executionSteps || [];
    }

    get hasLogExecutionSteps() {
        return this.logExecutionSteps.length > 0;
    }

    get logCascadingDml() {
        return (this.logAnalysis?.cascadingDml || []).map((d) => ({
            ...d,
            scopeLabel: d.isOtherObject ? 'Other Object (Rolled Back)' : 'Target Object (Rolled Back)',
            scopeBadgeClass: d.isOtherObject ? 'type-badge warn' : 'type-badge'
        }));
    }

    get hasLogCascadingDml() {
        return this.logCascadingDml.length > 0;
    }

    get logValidationRules() {
        return this.logAnalysis?.validationRules || [];
    }

    get hasLogValidationRules() {
        return this.logValidationRules.length > 0;
    }

    get logSoqlQueries() {
        return this.logAnalysis?.soqlQueries || [];
    }

    get hasLogSoqlQueries() {
        return this.logSoqlQueries.length > 0;
    }

    get logDebugLines() {
        return this.logAnalysis?.debugLines || [];
    }

    get hasLogDebugLines() {
        return this.logDebugLines.length > 0;
    }

    get logExceptions() {
        return this.logAnalysis?.exceptions || [];
    }

    get hasLogExceptions() {
        return this.logExceptions.length > 0;
    }

    get showLowWorkflowHint() {
        return Boolean(this.logAnalysis && this.logAnalysis.lowWorkflowLevelHint);
    }

    handleSubTabChange(event) {
        const sub = event.currentTarget.dataset.sub;
        if (sub) {
            this.activeSubTab = sub;
        }
    }

    handleDiffFilterMode(event) {
        const mode = event.currentTarget.dataset.mode;
        if (mode) {
            this.diffFilterMode = mode;
        }
    }

    handleToggleDiffCustomOnly() {
        this.diffCustomOnly = !this.diffCustomOnly;
    }

    handleDiffSearchInput(event) {
        this.diffSearchTerm = event.target.value || '';
    }

    handleBatchRowFilter(event) {
        const status = event.currentTarget.dataset.status;
        if (status) {
            this.batchRowFilter = status;
        }
    }

    handleToggleRowExpand(event) {
        const key = event.currentTarget.dataset.key;
        if (!key) return;
        this.expandedRowKeys = {
            ...this.expandedRowKeys,
            [key]: !this.expandedRowKeys[key]
        };
    }

    handleInspectRecordId(event) {
        const recId = event.currentTarget.dataset.id;
        if (!recId) return;
        this.dispatchEvent(new CustomEvent('inspectrecord', { detail: { recordId: recId } }));
    }

    handleOpenCapturedLog() {
        if (!this.capturedLog || !this.capturedLog.rawBody) return;
        this.dispatchEvent(
            new CustomEvent('openlog', {
                detail: {
                    logId: this.capturedLog.id || '',
                    rawBody: this.capturedLog.rawBody,
                    title: `Dry-Run ${this.operationLabel}`,
                    operation: this.capturedLog.operation || 'Dry-Run Simulation',
                    status: this.capturedLog.status || 'Success',
                    logLength: this.capturedLog.logLength || this.capturedLog.rawBody.length
                }
            })
        );
    }

    handleExportCsv() {
        if (!this.simulationResult) return;
        const csv = buildSimulationDiffCsv(this.simulationResult);
        const obj = this.simulationResult.objectApiName || 'SObject';
        const res = downloadTextFile(`${obj}_dryrun_${Date.now()}.csv`, csv);
        if (!res.ok) {
            this.dispatchEvent(new ShowToastEvent({ title: 'Download Failed', message: res.error, variant: 'error' }));
        }
    }

    handleExportJson() {
        if (!this.simulationResult) return;
        const payload = {
            simulation: this.simulationResult,
            logAnalysis: this.logAnalysis
                ? {
                      ...this.logAnalysis,
                      fieldAttributions:
                          this.logAnalysis.fieldAttributions instanceof Map
                              ? Object.fromEntries(this.logAnalysis.fieldAttributions.entries())
                              : this.logAnalysis.fieldAttributions
                  }
                : null
        };
        const obj = this.simulationResult.objectApiName || 'SObject';
        const res = downloadTextFile(`${obj}_dryrun_${Date.now()}.json`, JSON.stringify(payload, null, 2));
        if (!res.ok) {
            this.dispatchEvent(new ShowToastEvent({ title: 'Download Failed', message: res.error, variant: 'error' }));
        }
    }

    handleInspectRelatedTargets() {
        this.dispatchEvent(
            new CustomEvent('inspectrelated', {
                detail: { targets: this.pendingRelatedTargets }
            })
        );
    }

    handleProceed() {
        this.dispatchEvent(new CustomEvent('proceed'));
    }

    handleClose() {
        this.dispatchEvent(new CustomEvent('close'));
    }
}
