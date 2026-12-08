import { LightningElement, api, track } from 'lwc';
import { RefreshEvent } from 'lightning/refresh';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import USER_ID from '@salesforce/user/Id';
import simulateDmlApex from '@salesforce/apex/OrgCockpitSimulatorController.simulateDml';
import {
    copyTextToClipboard,
    downloadTextFile,
    isSameRecord,
    isValidSalesforceId,
    to18CharId
} from 'c/orgCockpitService';
import { inspectRelatedRecordsInDryRun, runSimulatedTransactionWithLog } from 'c/sfSimulationService';
import {
    SKIP_COLUMN_VALUE,
    UNMAPPED_COLUMN_VALUE,
    UPSERT_ID_FIELD,
    VALUE_MODE_DEFAULT_IF_BLANK,
    VALUE_MODE_FIXED,
    VALUE_MODE_NULL,
    VALUE_MODE_SOURCE,
    buildCsvFromRows,
    buildImportPayloads,
    buildInitialColumnMappings,
    buildTsvFromRows,
    evaluateColumnMapping,
    generateTemplateTsv,
    getExternalIdFields,
    parseImportData
} from './dataImportParser';
import { executeBulkApi2Import, executeRestCollectionsImport } from './dataImportEngine';

export default class SfDataImport extends LightningElement {
    _bridgeReady = false;
    _isActiveTab = false;
    _getObjectDescribeFn;

    @api
    get bridgeReady() {
        return this._bridgeReady;
    }
    set bridgeReady(val) {
        this._bridgeReady = Boolean(val);
        this.maybeLoadInitialDescribe();
    }

    @api
    get isActiveTab() {
        return this._isActiveTab;
    }
    set isActiveTab(val) {
        const next = Boolean(val);
        const becameActive = next && !this._isActiveTab;
        this._isActiveTab = next;
        if (becameActive) {
            this.maybeLoadInitialDescribe();
            this.syncImportTextareaDom();
        }
    }

    @api
    get getObjectDescribeFn() {
        return this._getObjectDescribeFn;
    }
    set getObjectDescribeFn(fn) {
        this._getObjectDescribeFn = fn;
        this.maybeLoadInitialDescribe();
    }

    maybeLoadInitialDescribe() {
        if (
            this._bridgeReady &&
            this._isActiveTab &&
            typeof this._getObjectDescribeFn === 'function' &&
            this.importObjectName &&
            !this.importObjectDescribe &&
            !this.isLoadingImportDescribe
        ) {
            this.loadImportObjectDescribe(this.importObjectName);
        }
    }

    @api readOnlyMode = false;
    @api isProduction = false;
    @api activeRecordId = '';
    @api allObjectsList = [];
    @api getObjectsCatalogFn;
    @api objectsCatalogVersion = 0;
    @api keyPrefixMap = {};
    @api restRequestFn;
    @api confirmWriteFn;
    @api simulateDmlFn;

    @track importAction = 'insert';
    @track importObjectName = 'Account';
    @track importObjectSearch = 'Account';
    @track showImportObjectDropdown = false;
    @track importObjectDescribe = null;
    @track isLoadingImportDescribe = false;
    @track importExternalIdField = '';
    @track importApiMode = 'rest';
    @track importBatchSize = 200;
    @track importConcurrency = 1;
    @track importAllOrNone = false;
    @track importTreatBlankAsNull = false;
    @track importAssignRuleMode = 'default';
    @track importAssignRuleId = '';

    @track importFormatOverride = 'auto';
    @track importDetectedFormat = '';
    @track importRawText = '';
    @track importParseError = '';
    @track importParseWarnings = [];
    @track importHeaders = [];
    @track importParsedRows = [];
    @track importColumnMappings = [];
    @track importDetectedObjectSuggestion = '';
    @track importSubTab = 'mapping';
    @track importUploadFileName = '';

    @track importValidationErrors = [];
    @track importValidationWarnings = [];
    @track importPreparedRows = [];
    @track importValidCount = 0;
    @track importInvalidCount = 0;

    @track isRunningImport = false;
    @track importStopRequested = false;
    @track importProgress = { processed: 0, succeeded: 0, failed: 0, skipped: 0, total: 0, durationMs: 0 };
    @track importBulkJob = null;
    @track importResults = [];
    @track importResultFilter = 'ALL';
    @track importResultSearch = '';
    @track importRunError = '';

    // Dry-Run Simulator state
    @track importSimulationSliceIndex = 0;
    @track captureSimulationLog = true;
    @track isSimulatingImport = false;
    @track isSimulatingImportRelated = false;
    @track importSimulationDrawerOpen = false;
    @track importSimulationResult = null;
    @track importSimulationLogAnalysis = null;
    @track importSimulationCapturedLog = null;
    @track importSimulationLogWarning = '';
    @track importSimulationPendingRelatedTargets = [];
    @track importSimulationError = '';

    _importDescribeSeq = 0;
    _importCustomRelInputs = {};
    _importConstantSeq = 0;
    _pendingRestoredMappings = null;
    _computedMappingsCache = null;
    _resultCountsCache = null;
    _filteredResultsCache = null;
    _lastImportSimRequestPayload = null;

    disconnectedCallback() {
        this.importStopRequested = true;
    }

    @api
    selectObject(objectName) {
        this.selectImportObjectAndLoad(objectName);
        this.syncImportTextareaDom();
    }

    @api
    loadExternalImport({ objectName, action, rawText, uploadFileName = '' } = {}) {
        if (action) {
            this.importAction = action;
        }
        this.importFormatOverride = 'auto';
        this.importUploadFileName = uploadFileName || '';
        this.importRawText = rawText || '';
        this.importResults = [];
        this.importBulkJob = null;
        this.importRunError = '';
        this.importProgress = { processed: 0, succeeded: 0, failed: 0, skipped: 0, total: 0, durationMs: 0 };
        if (objectName) {
            this.selectImportObjectAndLoad(objectName);
        }
        this.parseAndPrepareImportInput();
        this.syncImportTextareaDom();
    }

    @api
    stopActiveImport() {
        this.importStopRequested = true;
    }

    @api
    getWorkspaceSnapshot() {
        return {
            isRunningImport: Boolean(this.isRunningImport),
            importAction: this.importAction || 'insert',
            importObjectName: this.importObjectName || 'Account',
            importExternalIdField: this.importExternalIdField || '',
            importApiMode: this.importApiMode || 'rest',
            importBatchSize: this.importBatchSize || 200,
            importConcurrency: this.importConcurrency || 1,
            importAllOrNone: Boolean(this.importAllOrNone),
            importTreatBlankAsNull: Boolean(this.importTreatBlankAsNull),
            importAssignRuleMode: this.importAssignRuleMode || 'default',
            importAssignRuleId: this.importAssignRuleId || '',
            importFormatOverride: this.importFormatOverride || 'auto',
            importSubTab: this.importSubTab || 'mapping',
            importUploadFileName: this.importUploadFileName || '',
            importRawText: this.importRawText || '',
            columnMappings: (this.importColumnMappings || []).map((m) => ({
                sourceColumn: m.sourceColumn,
                targetField: m.targetField || UNMAPPED_COLUMN_VALUE,
                isVirtual: Boolean(m.isVirtual),
                valueMode: m.valueMode || (m.isVirtual ? VALUE_MODE_FIXED : VALUE_MODE_SOURCE),
                overrideValue: m.overrideValue === undefined || m.overrideValue === null ? '' : String(m.overrideValue),
                autoSkippedReason: m.autoSkippedReason || ''
            }))
        };
    }

    @api
    restoreWorkspaceSnapshot(snapshot) {
        if (!snapshot || typeof snapshot !== 'object') return;
        const prevObj = this.importObjectName;
        if (typeof snapshot.importAction === 'string' && snapshot.importAction) {
            this.importAction = snapshot.importAction;
        }
        if (typeof snapshot.importApiMode === 'string' && snapshot.importApiMode) {
            this.importApiMode = snapshot.importApiMode;
        }
        if (Number.isFinite(Number(snapshot.importBatchSize)) && Number(snapshot.importBatchSize) >= 1) {
            this.importBatchSize = Number(snapshot.importBatchSize);
        }
        if (Number.isFinite(Number(snapshot.importConcurrency)) && Number(snapshot.importConcurrency) >= 1) {
            this.importConcurrency = Number(snapshot.importConcurrency);
        }
        if (typeof snapshot.importAllOrNone === 'boolean') {
            this.importAllOrNone = snapshot.importAllOrNone;
        }
        if (typeof snapshot.importTreatBlankAsNull === 'boolean') {
            this.importTreatBlankAsNull = snapshot.importTreatBlankAsNull;
        }
        if (typeof snapshot.importAssignRuleMode === 'string' && snapshot.importAssignRuleMode) {
            this.importAssignRuleMode = snapshot.importAssignRuleMode;
        }
        if (typeof snapshot.importAssignRuleId === 'string') {
            this.importAssignRuleId = snapshot.importAssignRuleId;
        }
        if (typeof snapshot.importFormatOverride === 'string' && snapshot.importFormatOverride) {
            this.importFormatOverride = snapshot.importFormatOverride;
        }
        if (typeof snapshot.importSubTab === 'string' && snapshot.importSubTab) {
            this.importSubTab = snapshot.importSubTab;
        }
        if (typeof snapshot.importUploadFileName === 'string') {
            this.importUploadFileName = snapshot.importUploadFileName;
        }
        if (typeof snapshot.importObjectName === 'string' && snapshot.importObjectName) {
            this.importObjectName = snapshot.importObjectName;
            this.importObjectSearch = snapshot.importObjectName;
            if (prevObj !== snapshot.importObjectName) {
                this.importObjectDescribe = null;
            }
        }
        if (typeof snapshot.importExternalIdField === 'string') {
            this.importExternalIdField = snapshot.importExternalIdField;
        }
        this._pendingRestoredMappings =
            Array.isArray(snapshot.columnMappings) && snapshot.columnMappings.length > 0
                ? snapshot.columnMappings
                : null;
        if (typeof snapshot.importRawText === 'string' && snapshot.importRawText) {
            this.importRawText = snapshot.importRawText;
            this.parseAndPrepareImportInput();
            this.syncImportTextareaDom();
        }
        if (this.importObjectDescribe) {
            this.applyPendingRestoredMappings();
        } else if (this._bridgeReady && this.importObjectName && !this.isLoadingImportDescribe) {
            this.loadImportObjectDescribe(this.importObjectName);
        }
    }

    applyPendingRestoredMappings() {
        if (!this._pendingRestoredMappings || !this.importObjectDescribe) {
            return false;
        }
        const saved = this._pendingRestoredMappings;
        this._pendingRestoredMappings = null;

        const savedNonVirtual = new Map();
        const savedVirtual = [];
        const customRels = {};
        let maxConstSeq = this._importConstantSeq;

        saved.forEach((entry) => {
            if (!entry || typeof entry !== 'object' || typeof entry.sourceColumn !== 'string') return;
            if (entry.isVirtual) {
                savedVirtual.push(entry);
                const match = /^__const_(\d+)$/.exec(entry.sourceColumn);
                if (match) {
                    maxConstSeq = Math.max(maxConstSeq, Number(match[1]));
                }
            } else {
                savedNonVirtual.set(entry.sourceColumn, entry);
            }
            if (
                typeof entry.targetField === 'string' &&
                (entry.targetField.includes('.') || entry.targetField.includes(':'))
            ) {
                customRels[entry.sourceColumn] = entry.targetField;
            }
        });
        this._importConstantSeq = maxConstSeq;
        this._importCustomRelInputs = customRels;

        const baseMappings = buildInitialColumnMappings(
            this.importHeaders,
            this.importParsedRows,
            this.importObjectDescribe,
            this.importAction,
            this.importExternalIdField
        );
        const nextMappings = baseMappings.map((m) => {
            const prev = savedNonVirtual.get(m.sourceColumn);
            if (!prev) return m;
            return evaluateColumnMapping(
                m.sourceColumn,
                m.sampleValue,
                prev.targetField || UNMAPPED_COLUMN_VALUE,
                this.importObjectDescribe,
                this.importAction,
                this.importExternalIdField,
                prev.autoSkippedReason || m.autoSkippedReason || '',
                {
                    isVirtual: false,
                    valueMode: prev.valueMode || VALUE_MODE_SOURCE,
                    overrideValue:
                        prev.overrideValue === undefined || prev.overrideValue === null ? '' : prev.overrideValue
                }
            );
        });

        if (this.importAction !== 'delete') {
            savedVirtual.forEach((vm) => {
                nextMappings.push(
                    evaluateColumnMapping(
                        vm.sourceColumn,
                        '',
                        vm.targetField || UNMAPPED_COLUMN_VALUE,
                        this.importObjectDescribe,
                        this.importAction,
                        this.importExternalIdField,
                        '',
                        {
                            isVirtual: true,
                            valueMode: vm.valueMode || VALUE_MODE_FIXED,
                            overrideValue:
                                vm.overrideValue === undefined || vm.overrideValue === null ? '' : vm.overrideValue
                        }
                    )
                );
            });
        }

        this.importColumnMappings = nextMappings;
        this.recomputeImportPayloads();
        this.syncImportMappingSelectsDom();
        return true;
    }

    get isImportInsert() {
        return this.importAction === 'insert';
    }
    get isImportUpdate() {
        return this.importAction === 'update';
    }
    get isImportUpsert() {
        return this.importAction === 'upsert';
    }
    get isImportDelete() {
        return this.importAction === 'delete';
    }

    isImportOptionsOpen = false;

    get importOptionsToggleClass() {
        return `oc-btn ${this.isImportOptionsOpen ? 'active' : ''}`;
    }

    get importOptionsSummaryLabel() {
        if (this.isImportBulkMode) {
            return 'Bulk 2.0';
        }
        const parts = [`REST`, `${this.importBatchSize}`, `${this.importConcurrency}t`];
        if (this.importAllOrNone) {
            parts.push('AoN');
        }
        return parts.join(' · ');
    }

    get importTemplateMenuItems() {
        return [
            { id: 'insert-template', label: 'Insert Template', iconName: 'utility:insert_template' },
            { id: 'download-template', label: 'Download Template CSV', iconName: 'utility:download' }
        ];
    }

    get importResultsExportMenuItems() {
        const items = [
            { id: 'copy-excel', label: 'Copy Excel', iconName: 'utility:copy' },
            { id: 'download-csv', label: 'Download Results CSV', iconName: 'utility:spread' }
        ];
        if (this.hasImportFailedResults) {
            items.push({
                id: 'download-failed-csv',
                label: 'Download Failed CSV',
                iconName: 'utility:download',
                dividerBefore: true
            });
        }
        return items;
    }

    handleToggleImportOptions() {
        this.isImportOptionsOpen = !this.isImportOptionsOpen;
    }

    handleImportTemplateMenuSelect(event) {
        const actionId = event.detail?.id;
        if (actionId === 'insert-template') {
            this.handleGenerateImportTemplate();
        } else if (actionId === 'download-template') {
            this.handleDownloadImportTemplate();
        }
    }

    handleImportResultsExportMenuSelect(event) {
        const actionId = event.detail?.id;
        if (actionId === 'copy-excel') {
            this.handleCopyImportResultsExcel();
        } else if (actionId === 'download-csv') {
            this.handleDownloadImportResultsCsv();
        } else if (actionId === 'download-failed-csv') {
            this.handleDownloadImportFailedCsv();
        }
    }

    get chipImportInsertClass() {
        return `oc-seg-item ${this.isImportInsert ? 'active' : ''}`;
    }
    get chipImportUpdateClass() {
        return `oc-seg-item ${this.isImportUpdate ? 'active' : ''}`;
    }
    get chipImportUpsertClass() {
        return `oc-seg-item ${this.isImportUpsert ? 'active' : ''}`;
    }
    get chipImportDeleteClass() {
        return `oc-seg-item danger ${this.isImportDelete ? 'active' : ''}`;
    }

    get showImportWriteOptions() {
        return this.importAction !== 'delete';
    }
    get isImportRestMode() {
        return this.importApiMode === 'rest';
    }
    get isImportBulkMode() {
        return this.importApiMode === 'bulk';
    }

    get chipImportRestModeClass() {
        return `oc-seg-item ${this.isImportRestMode ? 'active' : ''}`;
    }
    get chipImportBulkModeClass() {
        return `oc-seg-item ${this.isImportBulkMode ? 'active' : ''}`;
    }
    get chipImportAllOrNoneClass() {
        return `oc-btn oc-btn-toggle ${this.importAllOrNone ? 'active' : ''}`;
    }
    get chipImportBlankAsNullClass() {
        return `oc-btn oc-btn-toggle ${this.importTreatBlankAsNull ? 'active' : ''}`;
    }

    get importConcurrencyOptions() {
        return [1, 2, 4, 6].map((n) => ({
            value: String(n),
            label: `${n} thread${n > 1 ? 's' : ''}`,
            selected: Number(this.importConcurrency) === n
        }));
    }

    get importAssignRuleModeOptions() {
        return [
            {
                value: 'default',
                label: 'Assignment Rules: Org Default',
                selected: this.importAssignRuleMode === 'default'
            },
            {
                value: 'disable',
                label: 'Assignment Rules: Disable (REST)',
                selected: this.importAssignRuleMode === 'disable'
            },
            { value: 'id', label: 'Assignment Rules: Specific Rule ID', selected: this.importAssignRuleMode === 'id' }
        ];
    }

    get isImportAssignRuleIdMode() {
        return this.showImportWriteOptions && this.importAssignRuleMode === 'id';
    }

    get importBulkAssignDisableHint() {
        return this.showImportWriteOptions && this.isImportBulkMode && this.importAssignRuleMode === 'disable';
    }

    getEffectiveObjectsList() {
        if (typeof this.getObjectsCatalogFn === 'function') {
            return this.getObjectsCatalogFn() || [];
        }
        return this.allObjectsList || [];
    }

    get filteredImportObjects() {
        const q = (this.importObjectSearch || '').trim().toLowerCase();
        const source = this.getEffectiveObjectsList();
        if (!q) {
            return source.slice(0, 50);
        }
        const prefixMatches = [];
        const otherMatches = [];
        for (const obj of source) {
            const nameLower = obj._nameLower || obj.name.toLowerCase();
            const labelLower = obj._labelLower !== undefined ? obj._labelLower : (obj.label || '').toLowerCase();
            const prefixLower = obj._prefixLower !== undefined ? obj._prefixLower : (obj.keyPrefix || '').toLowerCase();
            if (nameLower.startsWith(q) || labelLower.startsWith(q)) {
                prefixMatches.push(obj);
            } else if (nameLower.includes(q) || labelLower.includes(q) || (prefixLower && prefixLower === q)) {
                otherMatches.push(obj);
            }
            if (prefixMatches.length + otherMatches.length >= 60) break;
        }
        return [...prefixMatches, ...otherMatches].slice(0, 60);
    }

    get hasFilteredImportObjects() {
        return this.filteredImportObjects.length > 0;
    }

    get importExternalIdOptions() {
        const fields = getExternalIdFields(this.importObjectDescribe);
        return fields.map((f) => ({
            name: f.name,
            label: f.label,
            selected: f.name === this.importExternalIdField
        }));
    }

    get chipFormatAutoClass() {
        return `oc-seg-item ${this.importFormatOverride === 'auto' ? 'active' : ''}`;
    }
    get chipFormatTsvClass() {
        return `oc-seg-item ${this.importFormatOverride === 'tsv' ? 'active' : ''}`;
    }
    get chipFormatCsvClass() {
        return `oc-seg-item ${this.importFormatOverride === 'csv' ? 'active' : ''}`;
    }
    get chipFormatSemicolonClass() {
        return `oc-seg-item ${this.importFormatOverride === 'semicolon' ? 'active' : ''}`;
    }
    get chipFormatJsonClass() {
        return `oc-seg-item ${this.importFormatOverride === 'json' ? 'active' : ''}`;
    }

    get importDetectedFormatLabel() {
        return this.importDetectedFormat ? `Detected: ${this.importDetectedFormat.toUpperCase()}` : '';
    }

    get hasImportParsedData() {
        return this.importParsedRows.length > 0;
    }

    get hasImportParseWarnings() {
        return this.importParseWarnings.length > 0;
    }

    get importParseWarningsText() {
        return this.importParseWarnings.join(' | ');
    }

    get importDataSummaryLabel() {
        return `${this.importParsedRows.length} row(s) • ${this.importHeaders.length} col(s)`;
    }

    get isImportSubMapping() {
        return this.importSubTab === 'mapping';
    }
    get isImportSubPreview() {
        return this.importSubTab === 'preview';
    }
    get importSubTabMappingClass() {
        return `filter-chip ${this.isImportSubMapping ? 'active' : ''}`;
    }
    get importSubTabPreviewClass() {
        return `filter-chip ${this.isImportSubPreview ? 'active' : ''}`;
    }

    get importMappedCount() {
        return this.importColumnMappings.filter(
            (m) =>
                m.targetField &&
                m.targetField !== SKIP_COLUMN_VALUE &&
                m.targetField !== UNMAPPED_COLUMN_VALUE &&
                m.targetField !== '__REL__'
        ).length;
    }

    get importColumnCount() {
        return this.importColumnMappings.length;
    }

    get importPreviewCount() {
        return Math.min(20, this.importParsedRows.length);
    }

    getOverridePlaceholder(fieldType, isRelMode, valueMode) {
        if (isRelMode) return 'Parent External ID value';
        if (fieldType === 'date') return 'YYYY-MM-DD';
        if (fieldType === 'datetime') return 'YYYY-MM-DDTHH:mm:ssZ';
        if (fieldType === 'int') return 'Integer (e.g. 100)';
        if (fieldType === 'double' || fieldType === 'currency' || fieldType === 'percent') return 'Number (e.g. 99.50)';
        if (fieldType === 'id' || fieldType === 'reference') return '15/18-char Record ID';
        if (fieldType === 'multipicklist') return 'Semi-colon values (e.g. A;B)';
        return valueMode === VALUE_MODE_DEFAULT_IF_BLANK ? 'Fallback when blank...' : 'Enter value for all rows...';
    }

    get computedImportMappings() {
        const cache = this._computedMappingsCache;
        if (
            cache &&
            cache.importObjectDescribe === this.importObjectDescribe &&
            cache.importAction === this.importAction &&
            cache.importExternalIdField === this.importExternalIdField &&
            cache.importColumnMappings === this.importColumnMappings &&
            cache._importCustomRelInputs === this._importCustomRelInputs
        ) {
            return cache.result;
        }

        const descFields = Array.isArray(this.importObjectDescribe?.fields) ? this.importObjectDescribe.fields : [];
        const baseFields = descFields
            .filter((f) => {
                if (f.type === 'address' || f.type === 'location' || f.type === 'base64') return false;
                if (this.importAction === 'delete') return f.name === 'Id';
                if (this.importAction === 'insert') return f.createable === true;
                if (this.importAction === 'update') return f.name === 'Id' || f.updateable === true;
                if (this.importAction === 'upsert') {
                    return (
                        f.name === 'Id' ||
                        f.name === this.importExternalIdField ||
                        f.createable === true ||
                        f.updateable === true
                    );
                }
                return true;
            })
            .sort((a, b) => {
                if (a.name === 'Id') return -1;
                if (b.name === 'Id') return 1;
                if (a.name === 'Name') return -1;
                if (b.name === 'Name') return 1;
                return a.name.localeCompare(b.name);
            });

        const baseFieldSet = new Set(baseFields.map((f) => f.name));
        const virtualBaseFields = baseFields.filter(
            (f) => f.name !== 'Id' && !(this.importAction === 'upsert' && f.name === this.importExternalIdField)
        );
        const virtualFieldSet = new Set(virtualBaseFields.map((f) => f.name));
        const fieldByName = new Map(descFields.map((f) => [f.name, f]));

        const mapped = this.importColumnMappings.map((m) => {
            const isVirtual = Boolean(m.isVirtual);
            const isRelMode =
                m.targetField === '__REL__' ||
                m.isRelationshipRef ||
                (Boolean(m.targetField) && (m.targetField.includes('.') || m.targetField.includes(':')));
            const selectValue = isRelMode ? '__REL__' : m.targetField || UNMAPPED_COLUMN_VALUE;
            const customRelVal = Object.prototype.hasOwnProperty.call(this._importCustomRelInputs, m.sourceColumn)
                ? this._importCustomRelInputs[m.sourceColumn]
                : isRelMode && m.targetField !== '__REL__'
                  ? m.targetField
                  : '';

            const targetOptions = isVirtual
                ? [
                      {
                          value: UNMAPPED_COLUMN_VALUE,
                          label: '-- Select Target Field --',
                          selected: selectValue === UNMAPPED_COLUMN_VALUE
                      }
                  ]
                : [
                      {
                          value: SKIP_COLUMN_VALUE,
                          label: '-- Skip Column --',
                          selected: selectValue === SKIP_COLUMN_VALUE
                      },
                      {
                          value: UNMAPPED_COLUMN_VALUE,
                          label: '-- Unmapped (Ignore) --',
                          selected: selectValue === UNMAPPED_COLUMN_VALUE
                      }
                  ];

            if (this.importAction !== 'delete') {
                targetOptions.push({
                    value: '__REL__',
                    label: '-- Relationship External ID (Rel.Ext__c) --',
                    selected: selectValue === '__REL__'
                });
            }

            const eligibleSet = isVirtual ? virtualFieldSet : baseFieldSet;
            if (
                selectValue !== SKIP_COLUMN_VALUE &&
                selectValue !== UNMAPPED_COLUMN_VALUE &&
                selectValue !== '__REL__' &&
                !eligibleSet.has(selectValue)
            ) {
                const extraMeta = fieldByName.get(selectValue);
                targetOptions.push({
                    value: selectValue,
                    label: extraMeta?.label ? `${selectValue} (${extraMeta.label})` : selectValue,
                    selected: true
                });
            }

            const rowFields = isVirtual ? virtualBaseFields : baseFields;
            rowFields.forEach((f) => {
                targetOptions.push({
                    value: f.name,
                    label: f.label && f.label !== f.name ? `${f.name} (${f.label})` : f.name,
                    selected: selectValue === f.name
                });
            });

            const isKeyField =
                !isRelMode &&
                ((this.importAction === 'update' && m.targetField === 'Id') ||
                    (this.importAction === 'upsert' && m.targetField === this.importExternalIdField));
            const isMappedForOverride =
                isVirtual ||
                (Boolean(m.targetField) &&
                    m.targetField !== SKIP_COLUMN_VALUE &&
                    m.targetField !== UNMAPPED_COLUMN_VALUE);
            const canConfigureValueMode = this.showImportWriteOptions && !isKeyField && isMappedForOverride;
            const valueMode = m.valueMode || (isVirtual ? VALUE_MODE_FIXED : VALUE_MODE_SOURCE);
            const overrideValue =
                m.overrideValue === undefined || m.overrideValue === null ? '' : String(m.overrideValue);

            const valueModeOptions = isVirtual
                ? [
                      { value: VALUE_MODE_FIXED, label: 'Fixed Value', selected: valueMode === VALUE_MODE_FIXED },
                      { value: VALUE_MODE_NULL, label: 'Set to Null', selected: valueMode === VALUE_MODE_NULL }
                  ]
                : [
                      { value: VALUE_MODE_SOURCE, label: 'From Data', selected: valueMode === VALUE_MODE_SOURCE },
                      { value: VALUE_MODE_FIXED, label: 'Fixed Value', selected: valueMode === VALUE_MODE_FIXED },
                      { value: VALUE_MODE_NULL, label: 'Set to Null', selected: valueMode === VALUE_MODE_NULL },
                      {
                          value: VALUE_MODE_DEFAULT_IF_BLANK,
                          label: 'Default if Blank',
                          selected: valueMode === VALUE_MODE_DEFAULT_IF_BLANK
                      }
                  ];

            const showOverrideInput =
                canConfigureValueMode && (valueMode === VALUE_MODE_FIXED || valueMode === VALUE_MODE_DEFAULT_IF_BLANK);
            const isOverrideNull = canConfigureValueMode && valueMode === VALUE_MODE_NULL;
            const fieldType = !isRelMode && m.fieldMeta?.type ? m.fieldMeta.type.toLowerCase() : 'string';
            const isOverrideBoolean = showOverrideInput && fieldType === 'boolean';
            const overrideBoolEmpty = overrideValue === '';
            const overrideBoolTrue = overrideValue.toLowerCase() === 'true';
            const overrideBoolFalse = overrideValue.toLowerCase() === 'false';

            const activePicklistValues =
                showOverrideInput && fieldType === 'picklist' && Array.isArray(m.fieldMeta?.picklistValues)
                    ? m.fieldMeta.picklistValues.filter((pv) => pv && pv.active !== false)
                    : [];
            const hasOverridePicklist = activePicklistValues.length > 0;
            const overridePicklistOptions = hasOverridePicklist
                ? activePicklistValues.map((pv) => ({
                      value: pv.value,
                      label: pv.label && pv.label !== pv.value ? `${pv.label} (${pv.value})` : pv.value,
                      selected: overrideValue === pv.value
                  }))
                : [];
            if (
                hasOverridePicklist &&
                overrideValue &&
                !activePicklistValues.some((pv) => pv.value === overrideValue)
            ) {
                overridePicklistOptions.push({
                    value: overrideValue,
                    label: `${overrideValue} (custom)`,
                    selected: true
                });
            }

            let displaySampleValue = m.sampleValue;
            if (isVirtual) {
                if (valueMode === VALUE_MODE_NULL) {
                    displaySampleValue = 'NULL (#N/A)';
                } else if (overrideValue) {
                    displaySampleValue = overrideValue.length > 60 ? overrideValue.slice(0, 57) + '...' : overrideValue;
                } else {
                    displaySampleValue = '—';
                }
            }

            return {
                ...m,
                isVirtual,
                selectValue,
                showRelInput: isRelMode,
                relExprValue: customRelVal,
                targetOptions,
                isKeyField,
                canConfigureValueMode,
                valueMode,
                overrideValue,
                valueModeOptions,
                showOverrideInput,
                isOverrideNull,
                isOverrideBoolean,
                overrideBoolEmpty,
                overrideBoolTrue,
                overrideBoolFalse,
                hasOverridePicklist,
                overridePicklistOptions,
                overridePlaceholder: showOverrideInput
                    ? this.getOverridePlaceholder(fieldType, isRelMode, valueMode)
                    : '',
                displaySampleValue,
                rowClass: isVirtual ? 'row-constant' : ''
            };
        });

        this._computedMappingsCache = {
            importObjectDescribe: this.importObjectDescribe,
            importAction: this.importAction,
            importExternalIdField: this.importExternalIdField,
            importColumnMappings: this.importColumnMappings,
            _importCustomRelInputs: this._importCustomRelInputs,
            result: mapped
        };
        return mapped;
    }

    get importPreviewHeaders() {
        const cols = [];
        const active = this.importColumnMappings.filter(
            (m) =>
                m.targetField &&
                m.targetField !== SKIP_COLUMN_VALUE &&
                m.targetField !== UNMAPPED_COLUMN_VALUE &&
                m.targetField !== '__REL__'
        );
        if (this.importAction === 'update' || this.importAction === 'delete') {
            cols.push('Id');
        } else if (this.importAction === 'upsert' && this.importExternalIdField) {
            cols.push(this.importExternalIdField);
        }
        active.forEach((m) => {
            if (!cols.includes(m.targetField)) {
                if (this.importAction === 'insert' && m.targetField === 'Id') return;
                if (this.importAction === 'delete' && m.targetField !== 'Id') return;
                cols.push(m.targetField);
            }
        });
        return cols;
    }

    get importPreviewRows() {
        const headers = this.importPreviewHeaders;
        return this.importPreparedRows.slice(0, 20).map((r) => ({
            rowKey: `prev_${r.rowNumber}`,
            rowNumber: r.rowNumber,
            rowClass: r.validationError ? 'row-error' : '',
            statusLabel: r.validationError ? 'Error' : 'Ready',
            statusBadgeClass: r.validationError ? 'type-badge error' : 'type-badge good',
            validationError: r.validationError || '',
            cells: headers.map((h) => ({
                col: h,
                value: r.coercedFlat[h] === undefined || r.coercedFlat[h] === null ? '' : String(r.coercedFlat[h])
            }))
        }));
    }

    get hasImportRows() {
        return this.importParsedRows.length > 0;
    }
    get showImportEmptyHint() {
        return !this.hasImportRows && !this.isRunningImport;
    }
    get importEmptyHint() {
        const labels = { insert: 'Insert', update: 'Update', upsert: 'Upsert', delete: 'Delete' };
        return `Paste or upload rows above to map fields and run ${labels[this.importAction] || 'Import'}.`;
    }
    get hasImportValidationErrors() {
        return this.importValidationErrors.length > 0;
    }
    get showImportValidationErrors() {
        return this.hasImportRows && this.importValidationErrors.length > 0;
    }
    get hasImportValidationWarnings() {
        return this.importValidationWarnings.length > 0;
    }
    get showImportValidationWarnings() {
        return this.hasImportRows && this.importValidationWarnings.length > 0;
    }
    get importValidationErrorItems() {
        return this.importValidationErrors.map((message, idx) => ({ id: `val_err_${idx}`, message }));
    }
    get importValidationWarningItems() {
        return this.importValidationWarnings.map((message, idx) => ({ id: `val_warn_${idx}`, message }));
    }
    get importValidationErrorsText() {
        return this.importValidationErrors.join(' | ');
    }
    get importValidationWarningsText() {
        return this.importValidationWarnings.join(' | ');
    }

    get importRunButtonLabel() {
        if (this.isRunningImport) return 'Running Import...';
        const actionLabels = { insert: 'Insert', update: 'Update', upsert: 'Upsert', delete: 'Delete' };
        const label = actionLabels[this.importAction] || 'Import';
        return `Run ${label} (${this.importValidCount})`;
    }

    get importRunButtonVariant() {
        return this.importAction === 'delete' ? 'destructive' : 'brand';
    }

    get importRunButtonIcon() {
        return this.importAction === 'delete' ? 'utility:delete' : 'utility:upload';
    }

    get importStopButtonLabel() {
        if (this.importStopRequested) return 'Stopping...';
        return this.isImportBulkMode ? 'Abort Bulk Job' : 'Stop';
    }

    get isImportRunDisabled() {
        return (
            this.readOnlyMode ||
            this.isRunningImport ||
            !this.bridgeReady ||
            !this.importObjectName ||
            this.importParsedRows.length === 0 ||
            this.importValidationErrors.length > 0 ||
            this.importValidCount === 0
        );
    }

    get isImportSimulateDisabled() {
        return (
            this.isSimulatingImport ||
            this.isRunningImport ||
            !this.importObjectName ||
            this.importParsedRows.length === 0 ||
            this.importValidationErrors.length > 0 ||
            this.importValidCount === 0
        );
    }

    get importSimulationSliceSize() {
        return Math.min(200, Math.max(1, Number(this.importBatchSize) || 200));
    }

    get importSimulationSlices() {
        const validCount = Number(this.importValidCount || 0);
        const size = this.importSimulationSliceSize;
        if (validCount <= size) return [];
        const slices = [];
        for (let start = 0, idx = 0; start < validCount; start += size, idx++) {
            const end = Math.min(validCount, start + size);
            slices.push({
                value: String(idx),
                label: `Sim Slice: Rows ${start + 1}–${end}`,
                selected: idx === Number(this.importSimulationSliceIndex || 0)
            });
        }
        return slices;
    }

    get hasMultipleSimulationSlices() {
        return this.importSimulationSlices.length > 1;
    }

    get hasImportProgress() {
        return (
            this.importProgress.total > 0 &&
            (this.isRunningImport || this.importResults.length > 0 || this.importProgress.processed > 0)
        );
    }

    get importProgressPercent() {
        const total = this.importProgress.total || 0;
        if (!total) return 0;
        const done = this.importProgress.succeeded + this.importProgress.failed + this.importProgress.skipped;
        return Math.min(100, Math.round((done / total) * 100));
    }

    get importProgressBarStyle() {
        return `width: ${this.importProgressPercent}%`;
    }

    get importProgressFillClass() {
        return `import-progress-fill ${this.importProgress.failed > 0 ? 'has-errors' : ''}`;
    }

    get _importResultCounts() {
        const cache = this._resultCountsCache;
        if (cache && cache.importResults === this.importResults) {
            return cache.counts;
        }
        let succeeded = 0;
        let failed = 0;
        let skipped = 0;
        for (let i = 0; i < this.importResults.length; i++) {
            const r = this.importResults[i];
            if (!r) continue;
            if (r.status === 'Succeeded') succeeded++;
            else if (r.status === 'Failed') failed++;
            else if (r.status === 'Skipped') skipped++;
        }
        const counts = { succeeded, failed, skipped };
        this._resultCountsCache = { importResults: this.importResults, counts };
        return counts;
    }

    get hasImportResults() {
        return this.importResults.length > 0;
    }
    get importSucceededCount() {
        return this._importResultCounts.succeeded;
    }
    get importFailedCount() {
        return this._importResultCounts.failed;
    }
    get importSkippedCount() {
        return this._importResultCounts.skipped;
    }
    get hasImportFailedResults() {
        return this.importFailedCount > 0;
    }

    get chipImportResAllClass() {
        return `filter-chip ${this.importResultFilter === 'ALL' ? 'active' : ''}`;
    }
    get chipImportResSuccessClass() {
        return `filter-chip ${this.importResultFilter === 'Succeeded' ? 'active' : ''}`;
    }
    get chipImportResFailedClass() {
        return `filter-chip danger ${this.importResultFilter === 'Failed' ? 'active' : ''}`;
    }
    get chipImportResSkippedClass() {
        return `filter-chip ${this.importResultFilter === 'Skipped' ? 'active' : ''}`;
    }

    get allFilteredImportResults() {
        const cache = this._filteredResultsCache;
        if (
            cache &&
            cache.importResults === this.importResults &&
            cache.importResultFilter === this.importResultFilter &&
            cache.importResultSearch === this.importResultSearch
        ) {
            return cache.result;
        }
        const q = (this.importResultSearch || '').trim().toLowerCase();
        const result = this.importResults.filter((r) => {
            if (this.importResultFilter !== 'ALL' && r.status !== this.importResultFilter) return false;
            if (!q) return true;
            if (
                String(r.rowNumber).includes(q) ||
                (r.id && r.id.toLowerCase().includes(q)) ||
                (r.errors && r.errors.toLowerCase().includes(q)) ||
                (r.actionResult && r.actionResult.toLowerCase().includes(q))
            ) {
                return true;
            }
            if (r.sourceRow && typeof r.sourceRow === 'object') {
                for (const key in r.sourceRow) {
                    if (Object.prototype.hasOwnProperty.call(r.sourceRow, key)) {
                        const v = r.sourceRow[key];
                        if (v !== null && v !== undefined && String(v).toLowerCase().includes(q)) {
                            return true;
                        }
                    }
                }
            }
            return false;
        });
        this._filteredResultsCache = {
            importResults: this.importResults,
            importResultFilter: this.importResultFilter,
            importResultSearch: this.importResultSearch,
            result
        };
        return result;
    }

    get filteredImportResults() {
        return this.allFilteredImportResults.slice(0, 500).map((r, idx) => ({
            ...r,
            rowKey: `imp_res_${r.rowNumber}_${idx}`,
            rowClass: r.status === 'Failed' ? 'row-error' : r.status === 'Succeeded' ? 'row-success' : '',
            statusBadgeClass:
                r.status === 'Succeeded'
                    ? 'type-badge good'
                    : r.status === 'Failed'
                      ? 'type-badge error'
                      : 'type-badge warn',
            hasValidId: isValidSalesforceId(r.id),
            rowPreview: this.formatImportRowPreview(r.sourceRow)
        }));
    }

    get isImportResultsCapped() {
        return this.allFilteredImportResults.length > 500;
    }

    formatImportRowPreview(sourceRow) {
        if (!sourceRow || typeof sourceRow !== 'object') return '';
        return Object.entries(sourceRow)
            .slice(0, 5)
            .map(([k, v]) => `${k}: ${v === null || v === undefined ? '' : String(v)}`)
            .join(' | ');
    }

    syncImportTextareaDom() {
        Promise.resolve().then(() => {
            const textarea = this.template.querySelector('.import-data-editor');
            if (textarea && textarea.value !== this.importRawText) {
                textarea.value = this.importRawText;
            }
        });
    }

    syncImportMappingSelectsDom() {
        Promise.resolve().then(() => {
            const computed = this.computedImportMappings;
            const mapByCol = new Map(computed.map((m) => [m.sourceColumn, m]));
            this.template.querySelectorAll('.import-mapping-select').forEach((sel) => {
                const entry = mapByCol.get(sel.dataset.col);
                if (entry && sel.value !== entry.selectValue) {
                    sel.value = entry.selectValue;
                }
            });
            this.template.querySelectorAll('.import-value-mode-select').forEach((sel) => {
                const entry = mapByCol.get(sel.dataset.col);
                if (entry && sel.value !== entry.valueMode) {
                    sel.value = entry.valueMode;
                }
            });
            this.template.querySelectorAll('.import-override-select').forEach((sel) => {
                const entry = mapByCol.get(sel.dataset.col);
                if (entry && sel.value !== entry.overrideValue) {
                    sel.value = entry.overrideValue;
                }
            });
        });
    }

    async loadImportObjectDescribe(objectName) {
        if (typeof this.getObjectDescribeFn !== 'function') return null;
        const clean = (objectName || '').trim();
        if (!clean) {
            this.importObjectDescribe = null;
            this.recomputeImportMappingsAndPayloads();
            return null;
        }
        const seq = ++this._importDescribeSeq;
        this.isLoadingImportDescribe = true;
        try {
            const desc = await this.getObjectDescribeFn(clean, { useToolingApi: false });
            if (seq !== this._importDescribeSeq) return null;
            this.importObjectDescribe = desc;
            this.ensureDefaultImportExternalId(desc);
            if (!this.applyPendingRestoredMappings()) {
                this.recomputeImportMappingsAndPayloads();
            }
            return desc;
        } catch (err) {
            if (seq === this._importDescribeSeq) {
                this.importObjectDescribe = null;
                this.showToast('Object Describe Error', err.message || String(err), 'error');
            }
            return null;
        } finally {
            if (seq === this._importDescribeSeq) {
                this.isLoadingImportDescribe = false;
            }
        }
    }

    async selectImportObjectAndLoad(objName) {
        const clean = (objName || '').trim();
        if (!clean) return;
        this.importObjectName = clean;
        this.importObjectSearch = clean;
        this.showImportObjectDropdown = false;
        this.importDetectedObjectSuggestion = '';
        this.importExternalIdField = '';
        this._importCustomRelInputs = {};
        await this.loadImportObjectDescribe(clean);
    }

    ensureDefaultImportExternalId(desc) {
        const extFields = getExternalIdFields(desc);
        if (!extFields.some((f) => f.name === this.importExternalIdField)) {
            const preferred = extFields.find((f) => f.isCustomExternalId) || extFields[0];
            this.importExternalIdField = preferred ? preferred.name : UPSERT_ID_FIELD;
        }
    }

    handleImportActionChange(event) {
        const action = event.currentTarget.dataset.action;
        if (!action || action === this.importAction) return;
        this.importAction = action;
        if (action === 'upsert' && this.importObjectDescribe) {
            this.ensureDefaultImportExternalId(this.importObjectDescribe);
        }
        this.recomputeImportMappingsAndPayloads(action !== 'delete');
    }

    handleImportObjectSearchInput(event) {
        this.importObjectSearch = event.target.value || '';
        this.showImportObjectDropdown = true;
        const targetLower = this.importObjectSearch.trim().toLowerCase();
        const exact = this.getEffectiveObjectsList().find(
            (o) => (o._nameLower || o.name.toLowerCase()) === targetLower
        );
        if (exact && exact.name !== this.importObjectName) {
            this.importObjectName = exact.name;
            this.loadImportObjectDescribe(exact.name);
        }
    }

    handleImportObjectFocus() {
        this.showImportObjectDropdown = true;
    }

    handleImportObjectBlur() {
        this.showImportObjectDropdown = false;
    }

    handleImportDropdownMouseDown(event) {
        event.preventDefault();
    }

    handleSelectImportObject(event) {
        const objName = event.currentTarget.dataset.name;
        if (!objName) return;
        this.selectImportObjectAndLoad(objName);
    }

    handleApplyDetectedImportObject() {
        if (!this.importDetectedObjectSuggestion) return;
        this.selectImportObjectAndLoad(this.importDetectedObjectSuggestion);
    }

    handleImportExternalIdChange(event) {
        this.importExternalIdField = event.target.value || UPSERT_ID_FIELD;
        this.recomputeImportMappingsAndPayloads(true);
    }

    handleImportApiModeChange(event) {
        const mode = event.currentTarget.dataset.mode;
        if (!mode || mode === this.importApiMode) return;
        this.importApiMode = mode;
        this.recomputeImportPayloads();
    }

    handleImportBatchSizeChange(event) {
        const val = parseInt(event.target.value, 10);
        this.importBatchSize = Number.isNaN(val) ? 200 : Math.min(200, Math.max(1, val));
    }

    handleImportConcurrencyChange(event) {
        const val = parseInt(event.target.value, 10);
        this.importConcurrency = Number.isNaN(val) ? 1 : Math.min(6, Math.max(1, val));
    }

    handleToggleImportAllOrNone() {
        this.importAllOrNone = !this.importAllOrNone;
        this.recomputeImportPayloads();
    }

    handleToggleImportBlankAsNull() {
        this.importTreatBlankAsNull = !this.importTreatBlankAsNull;
        this.recomputeImportPayloads();
    }

    handleImportAssignRuleModeChange(event) {
        this.importAssignRuleMode = event.target.value || 'default';
    }

    handleImportAssignRuleIdChange(event) {
        this.importAssignRuleId = (event.target.value || '').trim();
    }

    handleImportFormatChange(event) {
        const fmt = event.currentTarget.dataset.format;
        if (!fmt || fmt === this.importFormatOverride) return;
        this.importFormatOverride = fmt;
        this.parseAndPrepareImportInput();
    }

    handleTriggerImportFileUpload() {
        const fileInput = this.template.querySelector('.import-file-input');
        if (fileInput) {
            fileInput.click();
        }
    }

    handleImportFileChange(event) {
        const file = event.target.files && event.target.files[0];
        event.target.value = '';
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            this.importUploadFileName = file.name;
            this.importRawText = typeof reader.result === 'string' ? reader.result : '';
            this.importFormatOverride = 'auto';
            this.parseAndPrepareImportInput();
            this.syncImportTextareaDom();
        };
        reader.onerror = () => {
            this.showToast('File Read Failed', `Could not read "${file.name}".`, 'error');
        };
        reader.readAsText(file);
    }

    handleImportRawTextInput(event) {
        this.importRawText = event.target.value || '';
        this.importUploadFileName = '';
        this.parseAndPrepareImportInput();
    }

    parseAndPrepareImportInput(preserveExistingMappings = false) {
        const parsed = parseImportData(this.importRawText, this.importFormatOverride);
        this.importDetectedFormat = parsed.detectedFormat || '';
        this.importParseError = parsed.error || '';
        this.importParseWarnings = parsed.warnings || [];
        this.importHeaders = parsed.headers || [];
        this.importParsedRows = parsed.rows || [];

        const prefixMap = this.keyPrefixMap || {};
        const detectedObj =
            parsed.detectedObjectType || (parsed.detectedKeyPrefix && prefixMap[parsed.detectedKeyPrefix]) || '';

        if (detectedObj && (!this.importObjectName || !this.importObjectSearch.trim())) {
            this.selectImportObjectAndLoad(detectedObj);
        } else if (detectedObj && detectedObj.toLowerCase() !== (this.importObjectName || '').toLowerCase()) {
            this.importDetectedObjectSuggestion = detectedObj;
        } else {
            this.importDetectedObjectSuggestion = '';
        }

        if (preserveExistingMappings && this.importColumnMappings.length > 0) {
            const prevNonVirtualMap = new Map(
                this.importColumnMappings.filter((m) => !m.isVirtual).map((m) => [m.sourceColumn, m])
            );
            const autoMapped = buildInitialColumnMappings(
                this.importHeaders,
                this.importParsedRows,
                this.importObjectDescribe,
                this.importAction,
                this.importExternalIdField
            );
            const nextMappings = autoMapped.map((m) => {
                const prev = prevNonVirtualMap.get(m.sourceColumn);
                if (prev && prev.targetField && prev.targetField !== UNMAPPED_COLUMN_VALUE) {
                    return evaluateColumnMapping(
                        m.sourceColumn,
                        m.sampleValue,
                        prev.targetField,
                        this.importObjectDescribe,
                        this.importAction,
                        this.importExternalIdField,
                        prev.autoSkippedReason || '',
                        {
                            isVirtual: false,
                            valueMode: prev.valueMode,
                            overrideValue: prev.overrideValue
                        }
                    );
                }
                return m;
            });

            if (this.importAction !== 'delete') {
                const mappedTargets = new Set(
                    nextMappings
                        .filter(
                            (m) =>
                                m.targetField &&
                                m.targetField !== SKIP_COLUMN_VALUE &&
                                m.targetField !== UNMAPPED_COLUMN_VALUE &&
                                m.targetField !== '__REL__'
                        )
                        .map((m) => m.targetField.toLowerCase())
                );
                this.importColumnMappings
                    .filter((m) => m.isVirtual)
                    .forEach((vm) => {
                        if (
                            vm.targetField &&
                            vm.targetField !== UNMAPPED_COLUMN_VALUE &&
                            vm.targetField !== '__REL__' &&
                            mappedTargets.has(vm.targetField.toLowerCase())
                        ) {
                            return;
                        }
                        if (vm.targetField === '__REL__') {
                            nextMappings.push({ ...vm });
                            return;
                        }
                        nextMappings.push(
                            evaluateColumnMapping(
                                vm.sourceColumn,
                                '',
                                vm.targetField,
                                this.importObjectDescribe,
                                this.importAction,
                                this.importExternalIdField,
                                '',
                                {
                                    isVirtual: true,
                                    valueMode: vm.valueMode,
                                    overrideValue: vm.overrideValue
                                }
                            )
                        );
                    });
            }

            this.importColumnMappings = nextMappings;
            this.recomputeImportPayloads();
            this.syncImportMappingSelectsDom();
            return;
        }

        this._importCustomRelInputs = {};
        this.recomputeImportMappingsAndPayloads();
    }

    recomputeImportMappingsAndPayloads(preserveVirtual = false) {
        const nextMappings = buildInitialColumnMappings(
            this.importHeaders,
            this.importParsedRows,
            this.importObjectDescribe,
            this.importAction,
            this.importExternalIdField
        );
        if (preserveVirtual && this.importAction !== 'delete') {
            this.importColumnMappings
                .filter((m) => m.isVirtual)
                .forEach((vm) => {
                    if (vm.targetField === '__REL__') {
                        nextMappings.push({ ...vm });
                        return;
                    }
                    nextMappings.push(
                        evaluateColumnMapping(
                            vm.sourceColumn,
                            '',
                            vm.targetField,
                            this.importObjectDescribe,
                            this.importAction,
                            this.importExternalIdField,
                            '',
                            {
                                isVirtual: true,
                                valueMode: vm.valueMode,
                                overrideValue: vm.overrideValue
                            }
                        )
                    );
                });
        }
        this.importColumnMappings = nextMappings;
        this.recomputeImportPayloads();
        this.syncImportMappingSelectsDom();
    }

    recomputeImportPayloads() {
        const result = buildImportPayloads({
            rows: this.importParsedRows,
            mappings: this.importColumnMappings,
            objectName: this.importObjectName,
            objectDescribe: this.importObjectDescribe,
            action: this.importAction,
            externalIdField: this.importExternalIdField,
            treatBlankAsNull: this.importTreatBlankAsNull,
            apiMode: this.importApiMode,
            allOrNone: this.importAllOrNone
        });
        this.importValidationErrors = result.globalErrors;
        this.importValidationWarnings = result.warnings;
        this.importPreparedRows = result.preparedRows;
        this.importValidCount = result.validCount;
        this.importInvalidCount = result.invalidCount;
        return result;
    }

    handleImportSubTabChange(event) {
        const sub = event.currentTarget.dataset.sub;
        if (sub) {
            this.importSubTab = sub;
        }
    }

    handleImportMappingChange(event) {
        const col = event.target.dataset.col;
        const selected = event.target.value;
        if (!col) return;

        if (selected === '__REL__') {
            const relExpr = this._importCustomRelInputs[col] || '';
            this.importColumnMappings = this.importColumnMappings.map((m) => {
                if (m.sourceColumn !== col) return m;
                const nextOverride =
                    m.targetField !== UNMAPPED_COLUMN_VALUE &&
                    m.targetField !== SKIP_COLUMN_VALUE &&
                    m.targetField !== '__REL__' &&
                    !m.isRelationshipRef
                        ? ''
                        : m.overrideValue;
                if (relExpr) {
                    return evaluateColumnMapping(
                        m.sourceColumn,
                        m.sampleValue,
                        relExpr,
                        this.importObjectDescribe,
                        this.importAction,
                        this.importExternalIdField,
                        '',
                        {
                            isVirtual: Boolean(m.isVirtual),
                            valueMode: m.valueMode,
                            overrideValue: nextOverride
                        }
                    );
                }
                return {
                    ...m,
                    targetField: '__REL__',
                    isRelationshipRef: false,
                    relationshipName: '',
                    externalIdField: '',
                    lookupFieldName: '',
                    fieldMeta: null,
                    valueMode: m.valueMode || (m.isVirtual ? VALUE_MODE_FIXED : VALUE_MODE_SOURCE),
                    overrideValue: nextOverride || '',
                    status: 'Enter Rel.ExtId',
                    statusBadgeClass: 'type-badge warn',
                    autoSkippedReason: ''
                };
            });
            this.recomputeImportPayloads();
            this.syncImportMappingSelectsDom();
            return;
        }

        delete this._importCustomRelInputs[col];
        this.importColumnMappings = this.importColumnMappings.map((m) => {
            if (m.sourceColumn !== col) return m;
            const nextOverride =
                m.targetField !== UNMAPPED_COLUMN_VALUE &&
                m.targetField !== SKIP_COLUMN_VALUE &&
                m.targetField !== selected
                    ? ''
                    : m.overrideValue;
            return evaluateColumnMapping(
                m.sourceColumn,
                m.sampleValue,
                selected,
                this.importObjectDescribe,
                this.importAction,
                this.importExternalIdField,
                '',
                {
                    isVirtual: Boolean(m.isVirtual),
                    valueMode: m.valueMode,
                    overrideValue: nextOverride
                }
            );
        });
        this.recomputeImportPayloads();
        this.syncImportMappingSelectsDom();
    }

    handleImportCustomRelInput(event) {
        const col = event.target.dataset.col;
        const expr = (event.target.value || '').trim();
        if (!col) return;
        this._importCustomRelInputs = { ...this._importCustomRelInputs, [col]: expr };

        this.importColumnMappings = this.importColumnMappings.map((m) => {
            if (m.sourceColumn !== col) return m;
            if (!expr) {
                return {
                    ...m,
                    targetField: '__REL__',
                    isRelationshipRef: false,
                    relationshipName: '',
                    externalIdField: '',
                    lookupFieldName: '',
                    fieldMeta: null,
                    status: 'Enter Rel.ExtId',
                    statusBadgeClass: 'type-badge warn',
                    autoSkippedReason: ''
                };
            }
            return evaluateColumnMapping(
                m.sourceColumn,
                m.sampleValue,
                expr,
                this.importObjectDescribe,
                this.importAction,
                this.importExternalIdField,
                '',
                {
                    isVirtual: Boolean(m.isVirtual),
                    valueMode: m.valueMode,
                    overrideValue: m.overrideValue
                }
            );
        });
        this.recomputeImportPayloads();
    }

    handleAddImportConstantMapping() {
        if (!this.showImportWriteOptions) return;
        const colKey = `__CONST_${++this._importConstantSeq}__`;
        const newRow = evaluateColumnMapping(
            colKey,
            '',
            UNMAPPED_COLUMN_VALUE,
            this.importObjectDescribe,
            this.importAction,
            this.importExternalIdField,
            '',
            {
                isVirtual: true,
                valueMode: VALUE_MODE_FIXED,
                overrideValue: ''
            }
        );
        this.importColumnMappings = [...this.importColumnMappings, newRow];
        this.recomputeImportPayloads();
        this.syncImportMappingSelectsDom();
    }

    handleRemoveImportConstantMapping(event) {
        const col = event.currentTarget.dataset.col;
        if (!col) return;
        delete this._importCustomRelInputs[col];
        this.importColumnMappings = this.importColumnMappings.filter((m) => m.sourceColumn !== col);
        this.recomputeImportPayloads();
        this.syncImportMappingSelectsDom();
    }

    handleImportValueModeChange(event) {
        const col = event.target.dataset.col;
        const newMode = event.target.value;
        if (!col || !newMode) return;

        this.importColumnMappings = this.importColumnMappings.map((m) => {
            if (m.sourceColumn !== col) return m;
            const keepOverride = newMode === VALUE_MODE_FIXED || newMode === VALUE_MODE_DEFAULT_IF_BLANK;
            const nextOverride = keepOverride ? m.overrideValue || '' : '';
            if (m.targetField === '__REL__') {
                return { ...m, valueMode: newMode, overrideValue: nextOverride };
            }
            return evaluateColumnMapping(
                m.sourceColumn,
                m.sampleValue,
                m.targetField,
                this.importObjectDescribe,
                this.importAction,
                this.importExternalIdField,
                m.autoSkippedReason || '',
                {
                    isVirtual: Boolean(m.isVirtual),
                    valueMode: newMode,
                    overrideValue: nextOverride
                }
            );
        });
        this.recomputeImportPayloads();
        this.syncImportMappingSelectsDom();
    }

    handleImportOverrideValueChange(event) {
        const col = event.target.dataset.col;
        const val = event.target.value ?? '';
        if (!col) return;

        this.importColumnMappings = this.importColumnMappings.map((m) => {
            if (m.sourceColumn !== col) return m;
            if (m.targetField === '__REL__') {
                return { ...m, overrideValue: val };
            }
            return evaluateColumnMapping(
                m.sourceColumn,
                m.sampleValue,
                m.targetField,
                this.importObjectDescribe,
                this.importAction,
                this.importExternalIdField,
                m.autoSkippedReason || '',
                {
                    isVirtual: Boolean(m.isVirtual),
                    valueMode: m.valueMode,
                    overrideValue: val
                }
            );
        });
        this.recomputeImportPayloads();
    }

    handleSkipNonKeyImportFields() {
        let skippedCount = 0;
        this.importColumnMappings = this.importColumnMappings.map((m) => {
            if (m.isVirtual) return m;
            const isKey =
                !m.isRelationshipRef &&
                ((this.importAction === 'update' && m.targetField === 'Id') ||
                    (this.importAction === 'upsert' && m.targetField === this.importExternalIdField));
            if (isKey) return m;
            delete this._importCustomRelInputs[m.sourceColumn];
            skippedCount++;
            return evaluateColumnMapping(
                m.sourceColumn,
                m.sampleValue,
                SKIP_COLUMN_VALUE,
                this.importObjectDescribe,
                this.importAction,
                this.importExternalIdField,
                'Skipped'
            );
        });
        this.recomputeImportPayloads();
        this.syncImportMappingSelectsDom();
        this.showToast(
            'Non-Key Columns Skipped',
            `Skipped ${skippedCount} non-key column(s). Map or add the field(s) you want to set.`,
            'info'
        );
    }

    handleAutoMapImportFields() {
        this._importCustomRelInputs = {};
        this.recomputeImportMappingsAndPayloads();
        this.showToast(
            'Fields Auto-Mapped',
            `Mapped ${this.importMappedCount} column(s) to ${this.importObjectName}.`,
            'info'
        );
    }

    handleSkipUnmappedImportFields() {
        this.importColumnMappings = this.importColumnMappings.map((m) => {
            if (m.isVirtual || m.targetField !== UNMAPPED_COLUMN_VALUE) return m;
            return evaluateColumnMapping(
                m.sourceColumn,
                m.sampleValue,
                SKIP_COLUMN_VALUE,
                this.importObjectDescribe,
                this.importAction,
                this.importExternalIdField,
                'Skipped'
            );
        });
        this.recomputeImportPayloads();
        this.syncImportMappingSelectsDom();
    }

    async handleGenerateImportTemplate() {
        if (!this.importObjectDescribe && this.importObjectName) {
            await this.loadImportObjectDescribe(this.importObjectName);
        }
        const tpl = generateTemplateTsv(this.importObjectDescribe, this.importAction, this.importExternalIdField);
        this.importRawText = tpl;
        this.importFormatOverride = 'auto';
        this.importUploadFileName = '';
        this.parseAndPrepareImportInput();
        this.syncImportTextareaDom();
        this.showToast(
            'Template Inserted',
            `Generated ${this.importAction} template for ${this.importObjectName}.`,
            'success'
        );
    }

    async handleDownloadImportTemplate() {
        if (!this.importObjectDescribe && this.importObjectName) {
            await this.loadImportObjectDescribe(this.importObjectName);
        }
        const tpl = generateTemplateTsv(this.importObjectDescribe, this.importAction, this.importExternalIdField);
        const headers = tpl.trim().split('\t');
        const csv = buildCsvFromRows(headers, []);
        this.triggerDownload(`${this.importObjectName || 'SObject'}_${this.importAction}_template.csv`, csv);
    }

    handleClearImportData() {
        this.importRawText = '';
        this.importUploadFileName = '';
        this.importDetectedFormat = '';
        this.importParseError = '';
        this.importParseWarnings = [];
        this.importHeaders = [];
        this.importParsedRows = [];
        this.importColumnMappings = [];
        this.importDetectedObjectSuggestion = '';
        this.importValidationErrors = [];
        this.importValidationWarnings = [];
        this.importPreparedRows = [];
        this.importValidCount = 0;
        this.importInvalidCount = 0;
        this.importResults = [];
        this.importBulkJob = null;
        this.importRunError = '';
        this.importProgress = { processed: 0, succeeded: 0, failed: 0, skipped: 0, total: 0, durationMs: 0 };
        this._importCustomRelInputs = {};
        this.syncImportTextareaDom();
    }

    async handleExecuteImport() {
        if (this.readOnlyMode) {
            this.showToast(
                'Safe Mode Active',
                'Unlock Read-Only Safe Mode in the header to run Data Import.',
                'warning'
            );
            return;
        }
        if (this.isRunningImport || typeof this.restRequestFn !== 'function') return;
        const prep = this.recomputeImportPayloads();
        if (!prep || prep.globalErrors.length > 0 || prep.preparedRows.length === 0 || prep.validCount === 0) {
            this.showToast(
                'Cannot Run Import',
                prep?.globalErrors?.[0] || 'Fix validation errors before running import.',
                'warning'
            );
            return;
        }

        let assignmentRuleId = '';
        let requestHeaders = null;
        if (this.showImportWriteOptions) {
            if (this.importAssignRuleMode === 'id') {
                if (!isValidSalesforceId(this.importAssignRuleId)) {
                    this.showToast(
                        'Invalid Assignment Rule ID',
                        'Enter a valid 15 or 18-character AssignmentRule ID.',
                        'warning'
                    );
                    return;
                }
                assignmentRuleId = to18CharId(this.importAssignRuleId);
                if (this.importApiMode === 'rest') {
                    requestHeaders = { 'Sforce-Auto-Assign': assignmentRuleId };
                }
            } else if (this.importAssignRuleMode === 'disable' && this.importApiMode === 'rest') {
                requestHeaders = { 'Sforce-Auto-Assign': 'FALSE' };
            }
        }

        if (typeof this.confirmWriteFn === 'function') {
            const allowed = await this.confirmWriteFn({
                operationType: 'import_' + this.importAction,
                objectName: this.importObjectName,
                recordCount: prep.validCount
            });
            if (!allowed) return;
        }

        this.isRunningImport = true;
        this.importStopRequested = false;
        this.importRunError = '';
        this.importBulkJob = null;
        this.importResults = [];
        this.importResultFilter = 'ALL';
        this.importProgress = {
            processed: 0,
            succeeded: 0,
            failed: 0,
            skipped: 0,
            total: prep.preparedRows.length,
            durationMs: 0
        };

        try {
            let outcome;
            if (this.importApiMode === 'bulk') {
                outcome = await executeBulkApi2Import({
                    preparedRows: prep.preparedRows,
                    mappings: this.importColumnMappings,
                    objectName: this.importObjectName,
                    action: this.importAction,
                    externalIdField: this.importExternalIdField,
                    treatBlankAsNull: this.importTreatBlankAsNull,
                    assignmentRuleId,
                    restRequest: (path, method, body, responseType, options) =>
                        this.restRequestFn(path, method, body, responseType, options),
                    isStopRequested: () => this.importStopRequested,
                    onStatusUpdate: (jobStatus) => {
                        this.importBulkJob = jobStatus;
                    }
                });
            } else {
                outcome = await executeRestCollectionsImport({
                    preparedRows: prep.preparedRows,
                    objectName: this.importObjectName,
                    action: this.importAction,
                    externalIdField: this.importExternalIdField,
                    batchSize: this.importBatchSize,
                    concurrency: this.importConcurrency,
                    allOrNone: this.importAllOrNone,
                    headers: requestHeaders,
                    restRequest: (path, method, body, responseType, options) =>
                        this.restRequestFn(path, method, body, responseType, options),
                    isStopRequested: () => this.importStopRequested,
                    onProgress: (prog) => {
                        this.importProgress = {
                            processed: prog.processed,
                            succeeded: prog.succeeded,
                            failed: prog.failed,
                            skipped: prog.skipped,
                            total: prog.total,
                            durationMs: prog.durationMs
                        };
                        this.importResults = prog.results;
                    }
                });
            }

            this.importResults = outcome.results || [];
            this.importProgress = {
                processed: outcome.succeeded + outcome.failed,
                succeeded: outcome.succeeded,
                failed: outcome.failed,
                skipped: outcome.skipped,
                total: outcome.total,
                durationMs: outcome.durationMs
            };

            if (outcome.jobErrorMessage && outcome.jobState === 'Failed') {
                this.importRunError = outcome.jobErrorMessage;
            }

            if (outcome.succeeded > 0) {
                const succeededIds = (outcome.results || [])
                    .filter((r) => r && r.status === 'Succeeded' && r.id)
                    .map((r) => to18CharId(r.id) || r.id);
                const affectedActiveRecord = Boolean(
                    this.activeRecordId && succeededIds.some((id) => isSameRecord(id, this.activeRecordId))
                );
                if (affectedActiveRecord) {
                    this.dispatchEvent(new RefreshEvent());
                }
                this.dispatchEvent(
                    new CustomEvent('recordsmodified', {
                        detail: {
                            recordIds: succeededIds,
                            objectName: this.importObjectName,
                            action: this.importAction,
                            succeededCount: outcome.succeeded,
                            affectedActiveRecord,
                            source: 'import'
                        }
                    })
                );
            }

            if (outcome.stopped) {
                this.showToast(
                    'Import Stopped',
                    `${outcome.succeeded} succeeded, ${outcome.failed} failed, ${outcome.skipped} skipped.`,
                    'warning'
                );
            } else if (outcome.failed > 0 && outcome.succeeded === 0) {
                this.showToast('Import Failed', `All ${outcome.failed} row(s) failed.`, 'error');
            } else if (outcome.failed > 0) {
                this.showToast(
                    'Import Completed with Errors',
                    `${outcome.succeeded} succeeded, ${outcome.failed} failed in ${outcome.durationMs} ms.`,
                    'warning'
                );
            } else {
                this.showToast(
                    'Import Complete',
                    `${outcome.succeeded} ${this.importObjectName} record(s) processed in ${outcome.durationMs} ms.`,
                    'success'
                );
            }
        } catch (err) {
            this.importRunError = err && err.message ? err.message : String(err);
            this.showToast('Import Error', this.importRunError, 'error');
        } finally {
            this.isRunningImport = false;
            this.importStopRequested = false;
        }
    }

    handleStopImport() {
        this.importStopRequested = true;
    }

    handleImportSimSliceChange(event) {
        const idx = Number(event.target.value);
        this.importSimulationSliceIndex = Number.isFinite(idx) && idx >= 0 ? idx : 0;
    }

    handleToggleCaptureSimLog(event) {
        this.captureSimulationLog = Boolean(event.target.checked);
    }

    async handleSimulateImport() {
        if (this.isSimulatingImport || this.isRunningImport) return;
        const prep = this.recomputeImportPayloads();
        if (!prep || prep.globalErrors.length > 0 || prep.preparedRows.length === 0 || prep.validCount === 0) {
            this.showToast(
                'Cannot Simulate Import',
                prep?.globalErrors?.[0] || 'Fix validation errors before simulating import.',
                'warning'
            );
            return;
        }

        const validPrepared = prep.preparedRows.filter((r) => !r.validationError);
        const sliceSize = this.importSimulationSliceSize;
        const sliceIdx = Math.min(
            Math.max(0, Number(this.importSimulationSliceIndex || 0)),
            Math.max(0, Math.ceil(validPrepared.length / sliceSize) - 1)
        );
        const sliceRows = validPrepared.slice(sliceIdx * sliceSize, (sliceIdx + 1) * sliceSize);

        if (this.isProduction && typeof this.confirmWriteFn === 'function') {
            const allowed = await this.confirmWriteFn({
                operationType: 'simulate_dry_run',
                objectName: this.importObjectName,
                recordCount: sliceRows.length
            });
            if (!allowed) return;
        }

        this.importSimulationDrawerOpen = true;
        this.isSimulatingImport = true;
        this.importSimulationError = '';
        this.importSimulationResult = null;
        this.importSimulationLogAnalysis = null;
        this.importSimulationCapturedLog = null;
        this.importSimulationLogWarning = '';
        this.importSimulationPendingRelatedTargets = [];

        try {
            const records = sliceRows.map((r) => {
                if (this.importAction === 'delete') {
                    return { Id: r.recordId };
                }
                const cloned = { ...(r.payload || {}) };
                delete cloned.attributes;
                if (this.importAction === 'insert') {
                    delete cloned.Id;
                }
                return cloned;
            });
            const rowNumbers = sliceRows.map((r) => r.rowNumber);
            const simInvoker = typeof this.simulateDmlFn === 'function' ? this.simulateDmlFn : simulateDmlApex;
            const requestPayload = {
                operation: this.importAction,
                objectApiName: this.importObjectName,
                externalIdField: this.importAction === 'upsert' ? this.importExternalIdField : '',
                allOrNone: Boolean(this.importAllOrNone),
                includeParentRollups: sliceRows.length <= 25,
                rowNumbers,
                records
            };
            this._lastImportSimRequestPayload = requestPayload;

            const out = await runSimulatedTransactionWithLog({
                simulateDmlFn: simInvoker,
                restRequestFn: this.restRequestFn,
                userId: USER_ID,
                captureLog: Boolean(this.captureSimulationLog),
                isProduction: Boolean(this.isProduction),
                requestPayload
            });

            this.importSimulationResult = out.simulationResult;
            this.importSimulationLogAnalysis = out.logAnalysis;
            this.importSimulationCapturedLog = out.capturedLog;
            this.importSimulationLogWarning = out.logCaptureWarning || '';
            this.importSimulationPendingRelatedTargets = out.pendingRelatedTargets || [];
        } catch (err) {
            this.importSimulationError = (err && err.body && err.body.message) || (err && err.message) || String(err);
        } finally {
            this.isSimulatingImport = false;
        }
    }

    async handleInspectRelatedFromSim(event) {
        const targets = (event && event.detail && event.detail.targets) || this.importSimulationPendingRelatedTargets;
        if (
            !targets ||
            !targets.length ||
            !this._lastImportSimRequestPayload ||
            !this.importSimulationResult ||
            this.isSimulatingImportRelated
        ) {
            return;
        }
        if (this.isProduction && typeof this.confirmWriteFn === 'function') {
            const allowed = await this.confirmWriteFn({
                operationType: 'simulate_dry_run',
                objectName: this._lastImportSimRequestPayload.objectApiName || this.importObjectName,
                recordCount: (this._lastImportSimRequestPayload.records || []).length
            });
            if (!allowed) return;
        }
        this.isSimulatingImportRelated = true;
        this.importSimulationError = '';
        try {
            const simInvoker = typeof this.simulateDmlFn === 'function' ? this.simulateDmlFn : simulateDmlApex;
            this.importSimulationResult = await inspectRelatedRecordsInDryRun({
                simulateDmlFn: simInvoker,
                requestPayload: this._lastImportSimRequestPayload,
                relatedDmlTargets: targets,
                simulationResult: this.importSimulationResult,
                logAnalysis: this.importSimulationLogAnalysis
            });
            this.importSimulationPendingRelatedTargets = [];
        } catch (err) {
            this.importSimulationError = (err && err.body && err.body.message) || (err && err.message) || String(err);
        } finally {
            this.isSimulatingImportRelated = false;
        }
    }

    handleCloseImportSimulation() {
        this.importSimulationDrawerOpen = false;
    }

    handleOpenCapturedLog(event) {
        this.dispatchEvent(new CustomEvent('openlog', { detail: event.detail }));
    }

    handleImportResultFilterChange(event) {
        const status = event.currentTarget.dataset.status;
        if (status) {
            this.importResultFilter = status;
        }
    }

    handleImportResultSearchChange(event) {
        this.importResultSearch = event.target.value || '';
    }

    handleInspectRelatedId(event) {
        const targetId = event.currentTarget.dataset.id;
        if (!targetId || !isValidSalesforceId(targetId)) return;
        this.dispatchEvent(new CustomEvent('inspectrecord', { detail: { recordId: targetId } }));
    }

    handleRetryFailedImportRows() {
        const failed = this.importResults.filter(
            (r) => r.status === 'Failed' && r.sourceRow && Object.keys(r.sourceRow).length > 0
        );
        if (!failed.length) return;

        const firstKeys = Object.keys(failed[0].sourceRow);
        const matchesOriginalHeaders =
            this.importHeaders.length > 0 && this.importHeaders.every((h) => firstKeys.includes(h));
        let retryHeaders;
        if (matchesOriginalHeaders) {
            retryHeaders = [...this.importHeaders];
        } else {
            const keySet = new Set();
            failed.forEach((r) => Object.keys(r.sourceRow).forEach((k) => keySet.add(k)));
            retryHeaders = Array.from(keySet);
        }

        const tsv = buildTsvFromRows(
            retryHeaders,
            failed.map((r) => retryHeaders.map((h) => r.sourceRow[h] ?? ''))
        );
        this.importRawText = tsv;
        this.importFormatOverride = 'auto';
        this.importUploadFileName = `Retry ${failed.length} Failed Row(s)`;
        this.importResults = [];
        this.importBulkJob = null;
        this.importRunError = '';
        this.importProgress = { processed: 0, succeeded: 0, failed: 0, skipped: 0, total: 0, durationMs: 0 };
        this.parseAndPrepareImportInput(matchesOriginalHeaders);
        this.syncImportTextareaDom();
        this.showToast('Failed Rows Loaded', `Loaded ${failed.length} failed row(s) back into Data Import.`, 'info');
    }

    buildImportResultExportTable(rowsToExport) {
        const sourceHeaderSet = new Set();
        rowsToExport.forEach((r) => {
            if (r.sourceRow) {
                Object.keys(r.sourceRow).forEach((k) => sourceHeaderSet.add(k));
            }
        });
        const sourceCols = Array.from(sourceHeaderSet);
        const headers = ['Row', '_Status', '_Action', '_RecordId', '_Errors', ...sourceCols];
        const rows = rowsToExport.map((r) => [
            r.rowNumber,
            r.status,
            r.actionResult || '',
            r.id || '',
            r.errors || '',
            ...sourceCols.map((c) =>
                r.sourceRow && r.sourceRow[c] !== undefined && r.sourceRow[c] !== null ? r.sourceRow[c] : ''
            )
        ]);
        return { headers, rows };
    }

    handleCopyImportResultsExcel() {
        const target = this.allFilteredImportResults;
        if (!target.length) return;
        const { headers, rows } = this.buildImportResultExportTable(target);
        const tsv = buildTsvFromRows(headers, rows);
        copyTextToClipboard(tsv).then(() => {
            this.showToast('Copied', `Copied ${target.length} import result(s) for Excel!`, 'success');
        });
    }

    handleDownloadImportResultsCsv() {
        const target = this.allFilteredImportResults;
        if (!target.length) return;
        const { headers, rows } = this.buildImportResultExportTable(target);
        const csv = buildCsvFromRows(headers, rows);
        this.triggerDownload(
            `${this.importObjectName || 'import'}_${this.importAction}_results_${Date.now()}.csv`,
            csv
        );
    }

    handleDownloadImportFailedCsv() {
        const failed = this.importResults.filter((r) => r.status === 'Failed');
        if (!failed.length) return;
        const { headers, rows } = this.buildImportResultExportTable(failed);
        const csv = buildCsvFromRows(headers, rows);
        this.triggerDownload(`${this.importObjectName || 'import'}_${this.importAction}_failed_${Date.now()}.csv`, csv);
    }

    triggerDownload(fileName, content) {
        const result = downloadTextFile(fileName, content);
        if (result.ok) {
            this.showToast('Download Started', `Downloading ${fileName}`, 'success');
        } else {
            this.showToast(
                'Download Failed',
                result.error || 'Browser blocked file download. Use Copy Excel instead.',
                'error'
            );
        }
    }

    showToast(title, message, variant = 'info') {
        this.dispatchEvent(new ShowToastEvent({ title, message, variant }));
    }
}
