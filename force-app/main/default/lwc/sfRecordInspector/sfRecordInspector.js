import { LightningElement, api, track, wire } from 'lwc';
import { NavigationMixin } from 'lightning/navigation';
import { RefreshEvent } from 'lightning/refresh';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import { createRecord, getRecord, updateRecord } from 'lightning/uiRecordApi';
import USER_ID from '@salesforce/user/Id';
import simulateDmlApex from '@salesforce/apex/OrgCockpitSimulatorController.simulateDml';
import {
    buildCsvString,
    coerceValueForFieldType,
    copyTextToClipboard,
    downloadTextFile,
    formatDateTimeForDisplay,
    formatFieldTypeBadge,
    isIsoDateTimeString,
    isSameRecord,
    isValidSalesforceId,
    to18CharId
} from 'c/orgCockpitService';
import { inspectRelatedRecordsInDryRun, runSimulatedTransactionWithLog } from 'c/sfSimulationService';
import { buildCloneDraftValues, buildCloneInsertPayload, isFieldCloneable } from './recordCloneHelper';
import { computeRecordFieldDiff, selectDefaultDiffPair } from './recordDiffHelper';

function escapeSoqlLike(value) {
    return String(value || '')
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/%/g, '\\%')
        .replace(/_/g, '\\_');
}

function escapeSoslTerm(value) {
    const trimmed = String(value || '')
        .trim()
        .replace(/^\*+|\*+$/g, '')
        .trim();
    if (!trimmed) return '';
    return trimmed.replace(/[?&|!{}[\]()^~*:\\"'+-]/g, '\\$&');
}

function extractSaveErrorMessage(err) {
    if (typeof err === 'string' && err.trim()) {
        return err.trim();
    }
    if (!err || typeof err !== 'object') {
        return 'Unknown error occurred while saving record.';
    }
    if (typeof err.message === 'string' && err.message.trim()) {
        return err.message.trim();
    }
    const body = err.body;
    if (typeof body === 'string' && body.trim()) {
        return body.trim();
    }
    if (Array.isArray(body)) {
        const msgs = body.map((item) => item && item.message).filter(Boolean);
        if (msgs.length > 0) {
            return [...new Set(msgs)].join(' | ');
        }
    }
    if (body && typeof body === 'object') {
        const output = body.output;
        if (output && typeof output === 'object') {
            const collected = [];
            if (output.fieldErrors && typeof output.fieldErrors === 'object') {
                Object.values(output.fieldErrors).forEach((arr) => {
                    if (Array.isArray(arr)) {
                        arr.forEach((fe) => {
                            if (fe && fe.message) collected.push(fe.message);
                        });
                    }
                });
            }
            if (Array.isArray(output.errors)) {
                output.errors.forEach((e) => {
                    if (e && e.message) collected.push(e.message);
                });
            }
            if (collected.length > 0) {
                return [...new Set(collected)].join(' | ');
            }
        }
        if (typeof body.message === 'string' && body.message.trim()) {
            return body.message.trim();
        }
    }
    return 'Unknown error occurred while saving record.';
}

const FIELD_VIEW_STORAGE_KEY = 'orgcockpit.recordInspector.fieldViewMode';

function loadSavedFieldViewMode() {
    try {
        const saved = window.localStorage && window.localStorage.getItem(FIELD_VIEW_STORAGE_KEY);
        return saved === 'grid' ? 'grid' : 'table';
    } catch {
        return 'table';
    }
}

export default class SfRecordInspector extends NavigationMixin(LightningElement) {
    @api bridgeReady = false;
    @api readOnlyMode = false;
    @api displayLocalTime = false;
    @api isProduction = false;
    @api isConsoleNavigation = false;
    @api restRequestFn;
    @api getObjectDescribeFn;
    @api resolveObjectNameFn;
    @api confirmWriteFn;
    @api getConsoleTabsFn;
    @api simulateDmlFn;
    @api evaluateFormulaFn;

    @track inspectRecordIdInput = '';
    @track inspectedRecordId = '';
    @track inspectedObjectName = '';
    @track inspectedObjectLabel = '';
    @track inspectedObjectCreateable = true;
    @track isInspectingRecord = false;
    @track recordInspectError = '';
    @track allRecordFields = [];
    @track recordFieldSearch = '';
    @track hideNullFields = false;
    @track customFieldsOnly = false;
    @track formulaFieldsOnly = false;
    @track editableFieldsOnly = false;
    @track fieldViewMode = loadSavedFieldViewMode();
    @track inlineEditMode = false;
    @track dirtyFieldValues = {};
    @track isSavingRecordEdits = false;
    @track isCloneMode = false;
    @track cloneDraftValues = {};
    @track cloneClearedUniqueFields = [];
    @track isCreatingClone = false;
    @track cloneOnlyCreateable = true;

    @track recordFinderObject = 'Account';
    @track recordFinderTerm = '';
    @track recordFinderResults = [];

    // Console Tabs Diff Workbench state
    @track isDiffPanelOpen = false;
    @track isLoadingDiff = false;
    @track diffError = '';
    @track consoleRecordTabs = [];
    @track diffLeftRecordId = '';
    @track diffRightRecordId = '';
    @track diffLeftMeta = null;
    @track diffRightMeta = null;
    @track diffRows = [];
    @track diffSummary = { totalFields: 0, changedCount: 0, sameCount: 0, onlyACount: 0, onlyBCount: 0 };
    @track diffChangesOnly = true;
    @track diffCustomOnly = false;
    @track diffHideBothNull = true;
    @track diffSearchTerm = '';

    // Dry-Run Simulator & Dynamic Formula Playground state
    @track isSimulatingRecord = false;
    @track isLoadingRelatedSim = false;
    @track simulationDrawerOpen = false;
    @track simulationResult = null;
    @track simulationLogAnalysis = null;
    @track simulationCapturedLog = null;
    @track simulationLogWarning = '';
    @track simulationPendingRelatedTargets = [];
    @track simulationError = '';
    @track captureSimulationLog = true;

    @track isFormulaPlaygroundOpen = false;
    @track activePlaygroundFormula = '';

    wiredUiRecordData = null;
    _recordInspectionSeq = 0;
    _filteredFieldsCache = null;
    _diffSeq = 0;
    _filteredDiffCache = null;
    _lastSimRequestPayload = null;

    @wire(getRecord, { recordId: '$inspectedRecordId', layoutTypes: ['Full'], modes: ['View'] })
    wiredInspectedRecordHandler({ data }) {
        if (data && isSameRecord(data.id, this.inspectedRecordId)) {
            this.wiredUiRecordData = data;
        }
    }

    @api
    setRecordIdInput(recordId) {
        const clean = recordId ? String(recordId).trim() : '';
        this.inspectRecordIdInput = isValidSalesforceId(clean) ? to18CharId(clean) : clean;
    }

    @api
    async inspect(recordId, preserveDrafts = false) {
        const clean = recordId ? String(recordId).trim() : '';
        if (!isValidSalesforceId(clean)) {
            this.recordInspectError = 'Please enter a valid 15 or 18-character Salesforce Record ID.';
            return;
        }
        const id18 = to18CharId(clean);
        this.inspectRecordIdInput = id18;
        await this.inspectRecord(id18, preserveDrafts);
    }

    @api
    getWorkspaceSnapshot() {
        return {
            recordId: this.inspectedRecordId || this.inspectRecordIdInput || '',
            recordFieldSearch: this.recordFieldSearch || '',
            hideNullFields: Boolean(this.hideNullFields),
            customFieldsOnly: Boolean(this.customFieldsOnly),
            formulaFieldsOnly: Boolean(this.formulaFieldsOnly),
            editableFieldsOnly: Boolean(this.editableFieldsOnly),
            fieldViewMode: this.fieldViewMode === 'grid' ? 'grid' : 'table',
            recordFinderObject: this.recordFinderObject || 'Account',
            recordFinderTerm: this.recordFinderTerm || ''
        };
    }

    @api
    restoreWorkspaceSnapshot(snapshot) {
        if (!snapshot || typeof snapshot !== 'object') return;
        if (typeof snapshot.recordFieldSearch === 'string') {
            this.recordFieldSearch = snapshot.recordFieldSearch;
        }
        if (typeof snapshot.hideNullFields === 'boolean') {
            this.hideNullFields = snapshot.hideNullFields;
        }
        if (typeof snapshot.customFieldsOnly === 'boolean') {
            this.customFieldsOnly = snapshot.customFieldsOnly;
        }
        if (typeof snapshot.formulaFieldsOnly === 'boolean') {
            this.formulaFieldsOnly = snapshot.formulaFieldsOnly;
        }
        if (typeof snapshot.editableFieldsOnly === 'boolean') {
            this.editableFieldsOnly = snapshot.editableFieldsOnly;
        }
        if (snapshot.fieldViewMode === 'grid' || snapshot.fieldViewMode === 'table') {
            this.fieldViewMode = snapshot.fieldViewMode;
        }
        if (typeof snapshot.recordFinderObject === 'string' && snapshot.recordFinderObject) {
            this.recordFinderObject = snapshot.recordFinderObject;
        }
        if (typeof snapshot.recordFinderTerm === 'string') {
            this.recordFinderTerm = snapshot.recordFinderTerm;
        }
        if (snapshot.recordId && isValidSalesforceId(snapshot.recordId)) {
            this.inspectRecordIdInput = to18CharId(snapshot.recordId);
        }
    }

    handleRecordIdInputChange(event) {
        this.inspectRecordIdInput = (event.target.value || '').trim();
    }

    handleInspectRecordClick() {
        const id = (this.inspectRecordIdInput || '').trim();
        if (!isValidSalesforceId(id)) {
            this.recordInspectError = 'Please enter a valid 15 or 18-character Salesforce Record ID.';
            return;
        }
        const id18 = to18CharId(id);
        this.inspectRecordIdInput = id18;
        this.dispatchEvent(new CustomEvent('recordselected', { detail: { recordId: id18 } }));
        this.inspectRecord(id18);
    }

    handleInspectRelatedId(event) {
        const targetId = event.currentTarget.dataset.id;
        if (!targetId || !isValidSalesforceId(targetId)) return;
        const id18 = to18CharId(targetId);
        this.inspectRecordIdInput = id18;
        this.dispatchEvent(new CustomEvent('recordselected', { detail: { recordId: id18 } }));
        this.inspectRecord(id18);
    }

    async inspectRecord(recordId, preserveDrafts = false) {
        if (
            typeof this.restRequestFn !== 'function' ||
            typeof this.getObjectDescribeFn !== 'function' ||
            typeof this.resolveObjectNameFn !== 'function'
        ) {
            return;
        }
        const inspectionSeq = ++this._recordInspectionSeq;
        if (!isSameRecord(recordId, this.inspectedRecordId)) {
            this.wiredUiRecordData = null;
        }
        this.isInspectingRecord = true;
        this.recordInspectError = '';
        if (!preserveDrafts) {
            this.allRecordFields = [];
            this.inspectedObjectName = '';
            this.inspectedObjectLabel = '';
            this.inspectedObjectCreateable = true;
            this.dirtyFieldValues = {};
            this.isCloneMode = false;
            this.cloneDraftValues = {};
            this.cloneClearedUniqueFields = [];
        }
        this.inspectedRecordId = recordId;

        try {
            const objName = await this.resolveObjectNameFn(recordId);
            if (inspectionSeq !== this._recordInspectionSeq) return;
            if (!objName) {
                throw new Error(`Could not resolve SObject type for Key Prefix "${recordId.substring(0, 3)}".`);
            }

            const [describe, recordRes] = await Promise.all([
                this.getObjectDescribeFn(objName, { useToolingApi: false }),
                this.restRequestFn(`/sobjects/${encodeURIComponent(objName)}/${encodeURIComponent(recordId)}`)
            ]);
            if (inspectionSeq !== this._recordInspectionSeq) return;

            const recordData = (recordRes && recordRes.body) || {};
            const uiRecordFields =
                this.wiredUiRecordData && isSameRecord(this.wiredUiRecordData.id, recordId)
                    ? this.wiredUiRecordData.fields
                    : {};
            this.inspectedObjectName = objName;
            this.inspectedObjectLabel = (describe && describe.label) || objName;
            this.inspectedObjectCreateable = describe ? describe.createable !== false : true;

            const fieldsMeta = (describe && describe.fields) || [];
            const fieldRows = fieldsMeta.map((f) => {
                const rawVal = recordData[f.name];
                const isNull = rawVal === null || rawVal === undefined || rawVal === '';
                let formattedVal = '';
                if (rawVal !== null && rawVal !== undefined) {
                    formattedVal = typeof rawVal === 'object' ? JSON.stringify(rawVal) : String(rawVal);
                }

                let relationshipDisplay = '';
                if (f.relationshipName && recordData[f.relationshipName] && recordData[f.relationshipName].Name) {
                    relationshipDisplay = recordData[f.relationshipName].Name;
                } else if (uiRecordFields && uiRecordFields[f.relationshipName]) {
                    relationshipDisplay = uiRecordFields[f.relationshipName].displayValue || '';
                }

                const isRef = (f.type === 'reference' || f.type === 'id') && isValidSalesforceId(formattedVal);
                const picklistVals = (f.picklistValues || []).filter((p) => p.active !== false);

                let badgeClass = 'type-badge';
                if (f.calculated) {
                    badgeClass = 'type-badge formula';
                } else if (f.custom) {
                    badgeClass = 'type-badge custom';
                }

                const apiName = f.name;
                const label = f.label || f.name;
                const typeLabel = formatFieldTypeBadge(f);
                return {
                    apiName,
                    label,
                    type: f.type || 'string',
                    typeLabel,
                    badgeClass,
                    rawValue: rawVal,
                    formattedValue: formattedVal,
                    isNull,
                    isCustom: f.custom === true,
                    isCalculated: f.calculated === true,
                    formula: f.calculatedFormula || '',
                    isUpdateable: f.updateable === true,
                    isCreateable: f.createable === true,
                    isUnique: f.unique === true,
                    isAutoNumber: f.autoNumber === true,
                    isRequiredOnCreate:
                        f.createable === true &&
                        f.nillable === false &&
                        f.defaultedOnCreate === false &&
                        f.type !== 'boolean',
                    isBoolean: f.type === 'boolean',
                    hasPicklist: f.type === 'picklist' && picklistVals.length > 0,
                    picklistValues: picklistVals,
                    isReferenceValue: isRef,
                    relationshipDisplay,
                    helpText: f.inlineHelpText || '',
                    _searchText: `${apiName}\n${label}\n${formattedVal}\n${typeLabel}`.toLowerCase()
                };
            });

            fieldRows.sort((a, b) => {
                if (a.apiName === 'Id') return -1;
                if (b.apiName === 'Id') return 1;
                if (a.apiName === 'Name') return -1;
                if (b.apiName === 'Name') return 1;
                return a.apiName.localeCompare(b.apiName);
            });

            this.allRecordFields = fieldRows;
        } catch (err) {
            if (inspectionSeq === this._recordInspectionSeq) {
                this.recordInspectError = err.message || String(err);
            }
        } finally {
            if (inspectionSeq === this._recordInspectionSeq) {
                this.isInspectingRecord = false;
            }
        }
    }

    get hasInspectedRecord() {
        return !this.isInspectingRecord && this.allRecordFields.length > 0;
    }

    get showRecordEmptyState() {
        return !this.isInspectingRecord && !this.hasInspectedRecord && !this.recordInspectError;
    }

    get filteredRecordFields() {
        const cache = this._filteredFieldsCache;
        if (
            cache &&
            cache.allRecordFields === this.allRecordFields &&
            cache.recordFieldSearch === this.recordFieldSearch &&
            cache.hideNullFields === this.hideNullFields &&
            cache.customFieldsOnly === this.customFieldsOnly &&
            cache.formulaFieldsOnly === this.formulaFieldsOnly &&
            cache.editableFieldsOnly === this.editableFieldsOnly &&
            cache.inlineEditMode === this.inlineEditMode &&
            cache.readOnlyMode === this.readOnlyMode &&
            cache.dirtyFieldValues === this.dirtyFieldValues &&
            cache.isCloneMode === this.isCloneMode &&
            cache.cloneDraftValues === this.cloneDraftValues &&
            cache.cloneOnlyCreateable === this.cloneOnlyCreateable &&
            cache.displayLocalTime === this.displayLocalTime
        ) {
            return cache.result;
        }

        const q = (this.recordFieldSearch || '').trim().toLowerCase();
        const canEdit = !this.readOnlyMode && this.inlineEditMode;
        const result = this.allRecordFields
            .filter((f) => {
                if (this.isCloneMode) {
                    if (this.cloneOnlyCreateable && !isFieldCloneable(f)) return false;
                    if (this.hideNullFields) {
                        const hasDraft = Object.prototype.hasOwnProperty.call(this.cloneDraftValues, f.apiName);
                        const val = hasDraft ? this.cloneDraftValues[f.apiName] : f.rawValue;
                        if (val === null || val === undefined || val === '') return false;
                    }
                } else {
                    if (this.hideNullFields && f.isNull) return false;
                    if (this.editableFieldsOnly && !f.isUpdateable) return false;
                }
                if (this.customFieldsOnly && !f.isCustom) return false;
                if (this.formulaFieldsOnly && !f.isCalculated) return false;
                if (!q) return true;
                return f._searchText
                    ? f._searchText.includes(q)
                    : f.apiName.toLowerCase().includes(q) ||
                          f.label.toLowerCase().includes(q) ||
                          f.formattedValue.toLowerCase().includes(q) ||
                          f.typeLabel.toLowerCase().includes(q);
            })
            .map((f) => {
                if (this.isCloneMode) {
                    const cloneable = isFieldCloneable(f);
                    const hasDraft = Object.prototype.hasOwnProperty.call(this.cloneDraftValues, f.apiName);
                    const draftVal = hasDraft ? this.cloneDraftValues[f.apiName] : f.rawValue;
                    const draftStr = draftVal === null || draftVal === undefined ? '' : String(draftVal);
                    const sourceStr = f.rawValue === null || f.rawValue === undefined ? '' : String(f.rawValue);
                    const isDirty = cloneable && draftStr !== sourceStr;
                    const showInlineInput = !this.readOnlyMode && cloneable;
                    const isDateTimeDisplay =
                        this.displayLocalTime && (f.type === 'datetime' || isIsoDateTimeString(f.formattedValue));
                    const displayValue = isDateTimeDisplay
                        ? formatDateTimeForDisplay(f.formattedValue, true)
                        : f.formattedValue;
                    const valueTitle = isDateTimeDisplay ? `Original UTC: ${f.formattedValue}` : '';
                    return {
                        ...f,
                        displayValue,
                        valueTitle,
                        isDirty,
                        rowClass: isDirty ? 'row-dirty' : '',
                        gridCardClass: `field-grid-card ${isDirty ? 'row-dirty' : ''} ${f.type === 'textarea' ? 'field-grid-card-wide' : ''}`,
                        gridCardTooltip: f.helpText
                            ? `${f.apiName} (${f.typeLabel}) — ${f.helpText}`
                            : `${f.apiName} (${f.typeLabel})`,
                        showInlineInput,
                        draftValue: draftStr,
                        draftBoolValue: Boolean(draftVal),
                        showRequiredBadge: f.isRequiredOnCreate,
                        showUniqueBadge: f.isUnique,
                        picklistOptions:
                            showInlineInput && f.hasPicklist
                                ? (f.picklistValues || []).map((p) => ({
                                      label: p.label,
                                      value: p.value,
                                      selected: p.value === draftStr
                                  }))
                                : []
                    };
                }

                const isDirty = Object.prototype.hasOwnProperty.call(this.dirtyFieldValues, f.apiName);
                const draftVal = isDirty ? this.dirtyFieldValues[f.apiName] : f.rawValue;
                const draftStr = draftVal === null || draftVal === undefined ? '' : String(draftVal);
                const showInlineInput = canEdit && f.isUpdateable;
                const isDateTimeDisplay =
                    this.displayLocalTime && (f.type === 'datetime' || isIsoDateTimeString(f.formattedValue));
                const displayValue = isDateTimeDisplay
                    ? formatDateTimeForDisplay(f.formattedValue, true)
                    : f.formattedValue;
                const valueTitle = isDateTimeDisplay ? `Original UTC: ${f.formattedValue}` : '';
                return {
                    ...f,
                    displayValue,
                    valueTitle,
                    isDirty,
                    rowClass: isDirty ? 'row-dirty' : '',
                    gridCardClass: `field-grid-card ${isDirty ? 'row-dirty' : ''} ${f.type === 'textarea' ? 'field-grid-card-wide' : ''}`,
                    gridCardTooltip: f.helpText
                        ? `${f.apiName} (${f.typeLabel}) — ${f.helpText}`
                        : `${f.apiName} (${f.typeLabel})`,
                    showInlineInput,
                    draftValue: draftStr,
                    draftBoolValue: Boolean(draftVal),
                    showRequiredBadge: false,
                    showUniqueBadge: false,
                    picklistOptions:
                        showInlineInput && f.hasPicklist
                            ? (f.picklistValues || []).map((p) => ({
                                  label: p.label,
                                  value: p.value,
                                  selected: p.value === draftStr
                              }))
                            : []
                };
            });

        this._filteredFieldsCache = {
            allRecordFields: this.allRecordFields,
            recordFieldSearch: this.recordFieldSearch,
            hideNullFields: this.hideNullFields,
            customFieldsOnly: this.customFieldsOnly,
            formulaFieldsOnly: this.formulaFieldsOnly,
            editableFieldsOnly: this.editableFieldsOnly,
            inlineEditMode: this.inlineEditMode,
            readOnlyMode: this.readOnlyMode,
            dirtyFieldValues: this.dirtyFieldValues,
            isCloneMode: this.isCloneMode,
            cloneDraftValues: this.cloneDraftValues,
            cloneOnlyCreateable: this.cloneOnlyCreateable,
            displayLocalTime: this.displayLocalTime,
            result
        };
        return result;
    }

    isRecordFinderOpen = false;

    get isTableView() {
        return this.fieldViewMode !== 'grid';
    }

    get isGridView() {
        return this.fieldViewMode === 'grid';
    }

    get viewTableBtnClass() {
        return `oc-seg-item ${this.isTableView ? 'active' : ''}`;
    }

    get viewGridBtnClass() {
        return `oc-seg-item ${this.isGridView ? 'active' : ''}`;
    }

    handleFieldViewModeChange(event) {
        const mode = event.currentTarget.dataset.view === 'grid' ? 'grid' : 'table';
        this.fieldViewMode = mode;
        try {
            if (window.localStorage) {
                window.localStorage.setItem(FIELD_VIEW_STORAGE_KEY, mode);
            }
        } catch {
            // Ignore storage quota or sandbox restrictions
        }
    }

    get recordFinderToggleClass() {
        return `oc-btn ${this.isRecordFinderOpen || this.hasRecordFinderResults ? 'active' : ''}`;
    }

    get showRecordFinderDrawer() {
        return this.isRecordFinderOpen || this.hasRecordFinderResults;
    }

    get hasRecordActionsMenu() {
        return Boolean(this.inspectedRecordId || this.isConsoleNavigation);
    }

    get recordActionsMenuItems() {
        const items = [];
        if (this.inspectedRecordId) {
            items.push({
                id: 'open-standard',
                label: 'Open Standard Page',
                iconName: 'utility:new_window'
            });
            if (this.isConsoleNavigation) {
                items.push({
                    id: 'open-subtab',
                    label: 'Open Subtab',
                    iconName: 'utility:add'
                });
            }
        }
        if (this.isConsoleNavigation) {
            items.push({
                id: 'diff-console-tabs',
                label: 'Diff Console Tabs',
                iconName: 'utility:side_list',
                dividerBefore: items.length > 0
            });
        }
        return items;
    }

    get recordExportMenuItems() {
        return [
            { id: 'export-json', label: 'Export JSON', iconName: 'utility:download' },
            { id: 'export-csv', label: 'Export CSV', iconName: 'utility:table' }
        ];
    }

    get diffExportMenuItems() {
        return [
            { id: 'diff-csv', label: 'Export Diff CSV', iconName: 'utility:table' },
            { id: 'diff-json', label: 'Export Diff JSON', iconName: 'utility:download' }
        ];
    }

    handleToggleRecordFinder() {
        this.isRecordFinderOpen = !this.isRecordFinderOpen;
    }

    handleRecordActionsMenuSelect(event) {
        const actionId = event.detail?.id;
        if (actionId === 'open-standard') {
            this.handleOpenStandardRecord();
        } else if (actionId === 'open-subtab') {
            this.handleOpenCurrentSubtab();
        } else if (actionId === 'diff-console-tabs') {
            this.handleOpenConsoleTabsDiff();
        }
    }

    handleRecordExportMenuSelect(event) {
        const actionId = event.detail?.id;
        if (actionId === 'export-json') {
            this.handleExportRecordJson();
        } else if (actionId === 'export-csv') {
            this.handleExportRecordCsv();
        }
    }

    handleDiffExportMenuSelect(event) {
        const actionId = event.detail?.id;
        if (actionId === 'diff-csv') {
            this.handleExportDiffCsv();
        } else if (actionId === 'diff-json') {
            this.handleExportDiffJson();
        }
    }

    get chipHideNullsClass() {
        return `oc-btn oc-btn-toggle ${this.hideNullFields ? 'active' : ''}`;
    }

    get chipCustomOnlyClass() {
        return `oc-btn oc-btn-toggle ${this.customFieldsOnly ? 'active' : ''}`;
    }

    get chipFormulaOnlyClass() {
        return `oc-btn oc-btn-toggle ${this.formulaFieldsOnly ? 'active' : ''}`;
    }

    get chipEditableOnlyClass() {
        return `oc-btn oc-btn-toggle ${this.editableFieldsOnly ? 'active' : ''}`;
    }

    get chipInlineEditModeClass() {
        return `oc-btn oc-btn-toggle ${!this.readOnlyMode && this.inlineEditMode ? 'active' : ''}`;
    }

    get inlineEditModeLabel() {
        if (this.readOnlyMode) return 'Inline Edit: Locked (Safe Mode)';
        return this.inlineEditMode ? 'Inline Edit: ON' : 'Inline Edit: OFF';
    }

    handleRecordFieldSearchChange(event) {
        this.recordFieldSearch = event.target.value;
    }

    handleToggleHideNulls() {
        this.hideNullFields = !this.hideNullFields;
    }

    handleToggleCustomOnly() {
        this.customFieldsOnly = !this.customFieldsOnly;
    }

    handleToggleFormulaOnly() {
        this.formulaFieldsOnly = !this.formulaFieldsOnly;
    }

    handleToggleEditableOnly() {
        this.editableFieldsOnly = !this.editableFieldsOnly;
    }

    handleToggleInlineEditMode() {
        if (this.readOnlyMode) {
            this.showToast('Safe Mode Active', 'Unlock Read-Only Safe Mode in the header to edit records.', 'warning');
            return;
        }
        this.inlineEditMode = !this.inlineEditMode;
    }

    handleFieldDraftInputChange(event) {
        const fieldName = event.target.dataset.field;
        if (this.isCloneMode) {
            this.cloneDraftValues = { ...this.cloneDraftValues, [fieldName]: event.target.value };
        } else {
            this.dirtyFieldValues = { ...this.dirtyFieldValues, [fieldName]: event.target.value };
        }
    }

    handleFieldDraftCheckboxChange(event) {
        const fieldName = event.target.dataset.field;
        if (this.isCloneMode) {
            this.cloneDraftValues = { ...this.cloneDraftValues, [fieldName]: event.target.checked };
        } else {
            this.dirtyFieldValues = { ...this.dirtyFieldValues, [fieldName]: event.target.checked };
        }
    }

    get isCloneButtonDisabled() {
        return this.readOnlyMode || !this.inspectedObjectCreateable || this.isInspectingRecord || this.isCreatingClone;
    }

    get cloneButtonTitle() {
        if (this.readOnlyMode) {
            return 'Read-Only Safe Mode is active. Unlock Safe Mode in the header to clone records.';
        }
        if (!this.inspectedObjectCreateable) {
            return `Cloning is not available because ${this.inspectedObjectName || 'this object'} is not createable.`;
        }
        if (this.isCloneMode) {
            return 'Currently in Clone Mode';
        }
        return 'Clone this record (pre-fills all createable fields for review before inserting)';
    }

    get cloneButtonClass() {
        return `oc-btn oc-adaptive-btn ${this.isCloneMode ? 'active' : ''}`;
    }

    get chipCloneCreateableOnlyClass() {
        return `oc-btn oc-btn-toggle ${this.cloneOnlyCreateable ? 'active' : ''}`;
    }

    get cloneInsertPayload() {
        return buildCloneInsertPayload(this.allRecordFields, this.cloneDraftValues);
    }

    get clonePayloadFieldCount() {
        return Object.keys(this.cloneInsertPayload).length;
    }

    get hasCloneClearedUniqueFields() {
        return this.cloneClearedUniqueFields.length > 0;
    }

    get cloneClearedUniqueSummary() {
        return this.cloneClearedUniqueFields.join(', ');
    }

    get showStickyEditBar() {
        return !this.isCloneMode && this.hasDirtyRecordEdits;
    }

    get dirtyFieldCount() {
        return Object.keys(this.dirtyFieldValues).length;
    }

    get hasDirtyRecordEdits() {
        return this.dirtyFieldCount > 0;
    }

    get isSaveRecordDisabled() {
        return this.isSavingRecordEdits || this.readOnlyMode;
    }

    get showSafeModeEditWarning() {
        return this.readOnlyMode && (this.inlineEditMode || this.hasDirtyRecordEdits || this.isCloneMode);
    }

    get isSimulateRecordDisabled() {
        return this.isSimulatingRecord || this.isSavingRecordEdits || !this.hasDirtyRecordEdits;
    }

    get isCreateCloneDisabled() {
        return (
            this.isCreatingClone ||
            this.readOnlyMode ||
            !this.inspectedObjectCreateable ||
            this.clonePayloadFieldCount === 0
        );
    }

    get isSimulateCloneDisabled() {
        return this.isSimulatingRecord || this.isCreatingClone || this.clonePayloadFieldCount === 0;
    }

    get simulationDrawerTitle() {
        return this.isCloneMode ? 'Record Clone Dry-Run Simulation' : 'Record Edit Dry-Run Simulation';
    }

    get simulationProceedLabel() {
        return this.isCloneMode ? 'Create Cloned Record' : 'Apply & Save Changes';
    }

    get simulationProceedDisabled() {
        return this.isCloneMode ? this.isCreateCloneDisabled : this.isSaveRecordDisabled;
    }

    get describeFieldsForPlayground() {
        return (this.allRecordFields || []).map((f) => ({
            apiName: f.apiName,
            label: f.label,
            typeLabel: f.typeLabel
        }));
    }

    get coercedDirtyFieldValues() {
        const out = {};
        const fieldMap = new Map(this.allRecordFields.map((f) => [f.apiName, f]));
        Object.entries(this.dirtyFieldValues || {}).forEach(([apiName, rawDraft]) => {
            const meta = fieldMap.get(apiName);
            out[apiName] = coerceValueForFieldType(rawDraft, meta ? meta.type : 'string');
        });
        return out;
    }

    get formulaPlaygroundBtnLabel() {
        return this.isFormulaPlaygroundOpen ? 'Hide Formula Playground' : 'Formula Playground';
    }

    handleToggleCaptureSimLog(event) {
        this.captureSimulationLog = Boolean(event.target.checked);
    }

    async handleSimulateInlineEdits() {
        const { inspectedRecordId, inspectedObjectName } = this;
        if (
            !this.hasDirtyRecordEdits ||
            !inspectedRecordId ||
            !inspectedObjectName ||
            this.isInspectingRecord ||
            this.isSimulatingRecord ||
            !this.allRecordFields.length
        ) {
            return;
        }

        if (this.isProduction && typeof this.confirmWriteFn === 'function') {
            const allowed = await this.confirmWriteFn({
                operationType: 'simulate_dry_run',
                objectName: inspectedObjectName,
                recordCount: 1,
                recordId: inspectedRecordId
            });
            if (!allowed) return;
        }

        this.simulationDrawerOpen = true;
        this.isSimulatingRecord = true;
        this.simulationError = '';
        this.simulationResult = null;
        this.simulationLogAnalysis = null;
        this.simulationCapturedLog = null;
        this.simulationLogWarning = '';
        this.simulationPendingRelatedTargets = [];

        try {
            const payload = this.coercedDirtyFieldValues;
            const simInvoker = typeof this.simulateDmlFn === 'function' ? this.simulateDmlFn : simulateDmlApex;
            const requestPayload = {
                operation: 'update',
                objectApiName: inspectedObjectName,
                allOrNone: false,
                includeParentRollups: true,
                records: [{ Id: inspectedRecordId, ...payload }]
            };
            this._lastSimRequestPayload = requestPayload;
            const out = await runSimulatedTransactionWithLog({
                simulateDmlFn: simInvoker,
                restRequestFn: this.restRequestFn,
                userId: USER_ID,
                captureLog: Boolean(this.captureSimulationLog),
                isProduction: Boolean(this.isProduction),
                requestPayload
            });
            this.simulationResult = out.simulationResult;
            this.simulationLogAnalysis = out.logAnalysis;
            this.simulationCapturedLog = out.capturedLog;
            this.simulationLogWarning = out.logCaptureWarning || '';
            this.simulationPendingRelatedTargets = out.pendingRelatedTargets || [];
        } catch (err) {
            this.simulationError = (err && err.body && err.body.message) || (err && err.message) || String(err);
        } finally {
            this.isSimulatingRecord = false;
        }
    }

    async handleInspectRelatedFromSim(event) {
        const targets = (event && event.detail && event.detail.targets) || this.simulationPendingRelatedTargets;
        if (
            !targets ||
            !targets.length ||
            !this._lastSimRequestPayload ||
            !this.simulationResult ||
            this.isLoadingRelatedSim
        ) {
            return;
        }
        if (this.isProduction && typeof this.confirmWriteFn === 'function') {
            const allowed = await this.confirmWriteFn({
                operationType: 'simulate_dry_run',
                objectName: this._lastSimRequestPayload.objectApiName || this.inspectedObjectName,
                recordCount: 1,
                recordId: this.inspectedRecordId
            });
            if (!allowed) return;
        }
        this.isLoadingRelatedSim = true;
        this.simulationError = '';
        try {
            const simInvoker = typeof this.simulateDmlFn === 'function' ? this.simulateDmlFn : simulateDmlApex;
            this.simulationResult = await inspectRelatedRecordsInDryRun({
                simulateDmlFn: simInvoker,
                requestPayload: this._lastSimRequestPayload,
                relatedDmlTargets: targets,
                simulationResult: this.simulationResult,
                logAnalysis: this.simulationLogAnalysis
            });
            this.simulationPendingRelatedTargets = [];
        } catch (err) {
            this.simulationError = (err && err.body && err.body.message) || (err && err.message) || String(err);
        } finally {
            this.isLoadingRelatedSim = false;
        }
    }

    handleCloseSimulation() {
        this.simulationDrawerOpen = false;
    }

    handleSimulationProceed() {
        if (this.isCloneMode) {
            this.handleCreateClone();
        } else {
            this.handleSaveInlineEdits();
        }
    }

    handleStartCloneMode() {
        if (this.readOnlyMode) {
            this.showToast('Safe Mode Active', 'Unlock Read-Only Safe Mode in the header to clone records.', 'warning');
            return;
        }
        if (!this.inspectedObjectCreateable) {
            this.showToast(
                'Clone Not Supported',
                `${this.inspectedObjectName || 'This object'} is not createable.`,
                'warning'
            );
            return;
        }
        if (this.isCloneMode || !this.allRecordFields.length) {
            return;
        }
        const { draftValues, clearedUniqueFields } = buildCloneDraftValues(
            this.allRecordFields,
            this.dirtyFieldValues,
            { clearUniqueFields: true }
        );
        this.cloneDraftValues = draftValues;
        this.cloneClearedUniqueFields = clearedUniqueFields;
        this.cloneOnlyCreateable = true;
        this.isCloneMode = true;
        this.simulationDrawerOpen = false;
        this.recordInspectError = '';
    }

    handleCancelCloneMode() {
        this.isCloneMode = false;
        this.cloneDraftValues = {};
        this.cloneClearedUniqueFields = [];
        this.simulationDrawerOpen = false;
        this.recordInspectError = '';
    }

    handleToggleCloneCreateableOnly() {
        this.cloneOnlyCreateable = !this.cloneOnlyCreateable;
    }

    async handleSimulateClone() {
        const { inspectedRecordId, inspectedObjectName } = this;
        if (
            !this.isCloneMode ||
            !inspectedObjectName ||
            this.isInspectingRecord ||
            this.isSimulatingRecord ||
            this.isCreatingClone ||
            !this.allRecordFields.length
        ) {
            return;
        }
        const payload = this.cloneInsertPayload;
        if (Object.keys(payload).length === 0) {
            return;
        }

        if (this.isProduction && typeof this.confirmWriteFn === 'function') {
            const allowed = await this.confirmWriteFn({
                operationType: 'simulate_dry_run',
                objectName: inspectedObjectName,
                recordCount: 1,
                recordId: inspectedRecordId
            });
            if (!allowed) return;
        }

        this.simulationDrawerOpen = true;
        this.isSimulatingRecord = true;
        this.simulationError = '';
        this.simulationResult = null;
        this.simulationLogAnalysis = null;
        this.simulationCapturedLog = null;
        this.simulationLogWarning = '';
        this.simulationPendingRelatedTargets = [];

        try {
            const simInvoker = typeof this.simulateDmlFn === 'function' ? this.simulateDmlFn : simulateDmlApex;
            const requestPayload = {
                operation: 'insert',
                objectApiName: inspectedObjectName,
                allOrNone: false,
                includeParentRollups: true,
                records: [payload]
            };
            this._lastSimRequestPayload = requestPayload;
            const out = await runSimulatedTransactionWithLog({
                simulateDmlFn: simInvoker,
                restRequestFn: this.restRequestFn,
                userId: USER_ID,
                captureLog: Boolean(this.captureSimulationLog),
                isProduction: Boolean(this.isProduction),
                requestPayload
            });
            this.simulationResult = out.simulationResult;
            this.simulationLogAnalysis = out.logAnalysis;
            this.simulationCapturedLog = out.capturedLog;
            this.simulationLogWarning = out.logCaptureWarning || '';
            this.simulationPendingRelatedTargets = out.pendingRelatedTargets || [];
        } catch (err) {
            this.simulationError = (err && err.body && err.body.message) || (err && err.message) || String(err);
        } finally {
            this.isSimulatingRecord = false;
        }
    }

    async handleCreateClone() {
        if (this.readOnlyMode) {
            this.showToast('Safe Mode Active', 'Unlock Read-Only Safe Mode in the header to clone records.', 'warning');
            return;
        }
        const { inspectedRecordId, inspectedObjectName } = this;
        if (
            !this.inspectedObjectCreateable ||
            !inspectedObjectName ||
            this.isInspectingRecord ||
            this.isCreatingClone ||
            !this.allRecordFields.length
        ) {
            return;
        }

        const payload = this.cloneInsertPayload;
        if (Object.keys(payload).length === 0) {
            this.showToast(
                'No Fields to Clone',
                'Populate at least one createable field before creating the cloned record.',
                'warning'
            );
            return;
        }

        if (typeof this.confirmWriteFn === 'function') {
            const allowed = await this.confirmWriteFn({
                operationType: 'record_clone',
                objectName: inspectedObjectName,
                recordCount: 1,
                recordId: inspectedRecordId
            });
            if (!allowed) return;
        }

        const inspectionSeq = this._recordInspectionSeq;
        this.isCreatingClone = true;
        this.recordInspectError = '';

        try {
            let createRes;
            try {
                createRes = await this.restRequestFn(
                    `/sobjects/${encodeURIComponent(inspectedObjectName)}`,
                    'POST',
                    payload
                );
            } catch (restErr) {
                if (restErr && restErr.status >= 400 && restErr.status < 500) {
                    throw restErr;
                }
                createRes = await createRecord({
                    apiName: inspectedObjectName,
                    fields: payload
                });
            }

            const rawNewId = (createRes && createRes.body && createRes.body.id) || (createRes && createRes.id) || '';
            const newRecordId = isValidSalesforceId(rawNewId) ? to18CharId(rawNewId) : rawNewId;

            this.isCloneMode = false;
            this.cloneDraftValues = {};
            this.cloneClearedUniqueFields = [];
            this.dirtyFieldValues = {};
            this.simulationDrawerOpen = false;

            this.dispatchEvent(new RefreshEvent());
            this.dispatchEvent(
                new CustomEvent('recordsmodified', {
                    detail: {
                        recordIds: newRecordId ? [newRecordId] : [],
                        objectName: inspectedObjectName,
                        action: 'create',
                        source: 'inspector'
                    }
                })
            );
            if (newRecordId) {
                this.dispatchEvent(new CustomEvent('recordselected', { detail: { recordId: newRecordId } }));
            }

            this.showToast(
                'Record Cloned',
                `Created ${inspectedObjectName} (${newRecordId || 'new record'}).`,
                'success'
            );

            if (inspectionSeq === this._recordInspectionSeq && newRecordId && isValidSalesforceId(newRecordId)) {
                this.inspectRecordIdInput = newRecordId;
                await this.inspectRecord(newRecordId);
            }
        } catch (err) {
            const message = 'Failed to clone record: ' + extractSaveErrorMessage(err);
            if (inspectionSeq === this._recordInspectionSeq) {
                this.recordInspectError = message;
            }
            this.showToast('Clone Failed', message, 'error');
        } finally {
            this.isCreatingClone = false;
        }
    }

    handleOpenCapturedLog(event) {
        this.dispatchEvent(new CustomEvent('openlog', { detail: event.detail }));
    }

    handleToggleFormulaPlayground() {
        this.isFormulaPlaygroundOpen = !this.isFormulaPlaygroundOpen;
    }

    handleCloseFormulaPlayground() {
        this.isFormulaPlaygroundOpen = false;
    }

    async handleTestFormulaField(event) {
        event.stopPropagation();
        const formula = event.currentTarget.dataset.formula || '';
        if (!formula) return;
        this.activePlaygroundFormula = formula;
        this.isFormulaPlaygroundOpen = true;
        await Promise.resolve();
        const pg = this.template.querySelector('c-sf-formula-playground');
        if (pg && typeof pg.loadFormula === 'function') {
            pg.loadFormula(formula, { autoEvaluate: true });
        }
    }

    handleInspectFromPlayground(event) {
        const recId = event.detail && event.detail.recordId;
        if (!recId || !isValidSalesforceId(recId)) return;
        const id18 = to18CharId(recId);
        this.inspectRecordIdInput = id18;
        this.dispatchEvent(new CustomEvent('recordselected', { detail: { recordId: id18 } }));
        this.inspectRecord(id18);
    }

    handleDiscardInlineEdits() {
        this.dirtyFieldValues = {};
    }

    async handleSaveInlineEdits() {
        if (this.readOnlyMode) {
            this.showToast('Safe Mode Active', 'Unlock Read-Only Safe Mode in the header to save changes.', 'warning');
            return;
        }
        const { inspectedRecordId, inspectedObjectName, dirtyFieldValues } = this;
        if (
            !this.hasDirtyRecordEdits ||
            !inspectedRecordId ||
            !inspectedObjectName ||
            this.isInspectingRecord ||
            this.isSavingRecordEdits ||
            !this.allRecordFields.length
        ) {
            return;
        }

        if (typeof this.confirmWriteFn === 'function') {
            const allowed = await this.confirmWriteFn({
                operationType: 'record_save',
                objectName: inspectedObjectName,
                recordCount: this.dirtyFieldCount
            });
            if (!allowed) return;
        }

        const inspectionSeq = this._recordInspectionSeq;
        this.isSavingRecordEdits = true;
        this.recordInspectError = '';

        try {
            const payload = {};
            const fieldMap = new Map(this.allRecordFields.map((f) => [f.apiName, f]));

            Object.entries(dirtyFieldValues).forEach(([apiName, rawDraft]) => {
                const meta = fieldMap.get(apiName);
                payload[apiName] = coerceValueForFieldType(rawDraft, meta ? meta.type : 'string');
            });

            try {
                await this.restRequestFn(
                    `/sobjects/${encodeURIComponent(inspectedObjectName)}/${encodeURIComponent(inspectedRecordId)}`,
                    'PATCH',
                    payload
                );
            } catch (restErr) {
                if (restErr && restErr.status >= 400 && restErr.status < 500) {
                    throw restErr;
                }
                await updateRecord({
                    fields: {
                        ...payload,
                        Id: inspectedRecordId
                    }
                });
            }

            this.dispatchEvent(new RefreshEvent());
            this.dispatchEvent(
                new CustomEvent('recordsmodified', {
                    detail: {
                        recordIds: [inspectedRecordId],
                        objectName: inspectedObjectName,
                        action: 'update',
                        source: 'inspector'
                    }
                })
            );
            this.showToast(
                'Record Updated',
                `Saved ${Object.keys(payload).length} field(s) on ${inspectedObjectName}.`,
                'success'
            );
            if (inspectionSeq === this._recordInspectionSeq) {
                this.dirtyFieldValues = Object.fromEntries(
                    Object.entries(this.dirtyFieldValues).filter(([field, value]) => value !== dirtyFieldValues[field])
                );
                await this.inspectRecord(inspectedRecordId, true);
            }
        } catch (err) {
            const message = 'Failed to save changes: ' + extractSaveErrorMessage(err);
            if (inspectionSeq === this._recordInspectionSeq) this.recordInspectError = message;
            this.showToast('Update Failed', message, 'error');
        } finally {
            this.isSavingRecordEdits = false;
        }
    }

    handleOpenStandardRecord() {
        if (!this.inspectedRecordId) return;
        this[NavigationMixin.Navigate]({
            type: 'standard__recordPage',
            attributes: {
                recordId: this.inspectedRecordId,
                actionName: 'view'
            }
        });
    }

    handleOpenCurrentSubtab() {
        if (!this.inspectedRecordId) return;
        this.dispatchEvent(
            new CustomEvent('opensubtab', {
                detail: {
                    recordId: this.inspectedRecordId,
                    label: this.inspectedObjectLabel || this.inspectedObjectName || ''
                }
            })
        );
    }

    handleOpenRelatedSubtab(event) {
        event.stopPropagation();
        const targetId = event.currentTarget.dataset.id;
        if (!targetId || !isValidSalesforceId(targetId)) return;
        const label = event.currentTarget.dataset.label || '';
        this.dispatchEvent(
            new CustomEvent('opensubtab', {
                detail: {
                    recordId: to18CharId(targetId),
                    label
                }
            })
        );
    }

    // =========================================================================
    // DIFF OPEN CONSOLE TABS WORKBENCH
    // =========================================================================

    @api
    async openConsoleTabsDiff() {
        this.isDiffPanelOpen = true;
        this.diffError = '';
        await this.refreshConsoleRecordTabs({ autoRunDiff: true });
    }

    handleOpenConsoleTabsDiff() {
        this.openConsoleTabsDiff();
    }

    handleCloseDiffPanel() {
        this.isDiffPanelOpen = false;
    }

    handleRefreshConsoleTabs() {
        this.refreshConsoleRecordTabs({ autoRunDiff: false });
    }

    async refreshConsoleRecordTabs({ autoRunDiff = false } = {}) {
        let tabs = [];
        if (typeof this.getConsoleTabsFn === 'function') {
            try {
                const res = await this.getConsoleTabsFn();
                tabs = Array.isArray(res) ? res : [];
            } catch {
                tabs = [];
            }
        }
        this.consoleRecordTabs = tabs;

        const pair = selectDefaultDiffPair(tabs, this.inspectedRecordId || '');
        if (!this.diffLeftRecordId || !isValidSalesforceId(this.diffLeftRecordId)) {
            this.diffLeftRecordId = pair.leftId;
        }
        if (
            !this.diffRightRecordId ||
            !isValidSalesforceId(this.diffRightRecordId) ||
            this.diffRightRecordId === this.diffLeftRecordId
        ) {
            this.diffRightRecordId = pair.rightId;
        }

        if (autoRunDiff && isValidSalesforceId(this.diffLeftRecordId) && isValidSalesforceId(this.diffRightRecordId)) {
            await this.runConsoleTabsDiff();
        }
    }

    get hasConsoleRecordTabs() {
        return this.consoleRecordTabs.length > 0;
    }

    get diffTabOptionsLeft() {
        return this.consoleRecordTabs.map((t) => ({
            value: t.recordId,
            label: `${t.title}${t.objectApiName ? ' (' + t.objectApiName + ')' : ''}${t.isFocused ? ' ★' : ''}`,
            selected: isSameRecord(t.recordId, this.diffLeftRecordId)
        }));
    }

    get diffTabOptionsRight() {
        return this.consoleRecordTabs.map((t) => ({
            value: t.recordId,
            label: `${t.title}${t.objectApiName ? ' (' + t.objectApiName + ')' : ''}${t.isFocused ? ' ★' : ''}`,
            selected: isSameRecord(t.recordId, this.diffRightRecordId)
        }));
    }

    get isRunDiffDisabled() {
        return (
            this.isLoadingDiff ||
            !isValidSalesforceId(this.diffLeftRecordId) ||
            !isValidSalesforceId(this.diffRightRecordId)
        );
    }

    get hasDiffResults() {
        return !this.isLoadingDiff && this.diffRows.length > 0;
    }

    get diffChangesOnlyChipClass() {
        return `filter-chip ${this.diffChangesOnly ? 'active' : ''}`;
    }

    get diffCustomOnlyChipClass() {
        return `filter-chip ${this.diffCustomOnly ? 'active' : ''}`;
    }

    get diffHideBothNullChipClass() {
        return `filter-chip ${this.diffHideBothNull ? 'active' : ''}`;
    }

    get diffLeftHeaderLabel() {
        if (!this.diffLeftMeta) return this.diffLeftRecordId || 'Record A';
        return `${this.diffLeftMeta.objectName} (${this.diffLeftMeta.recordId})`;
    }

    get diffRightHeaderLabel() {
        if (!this.diffRightMeta) return this.diffRightRecordId || 'Record B';
        return `${this.diffRightMeta.objectName} (${this.diffRightMeta.recordId})`;
    }

    get filteredDiffRows() {
        const cache = this._filteredDiffCache;
        if (
            cache &&
            cache.diffRows === this.diffRows &&
            cache.diffChangesOnly === this.diffChangesOnly &&
            cache.diffCustomOnly === this.diffCustomOnly &&
            cache.diffHideBothNull === this.diffHideBothNull &&
            cache.diffSearchTerm === this.diffSearchTerm &&
            cache.displayLocalTime === this.displayLocalTime
        ) {
            return cache.result;
        }
        const q = (this.diffSearchTerm || '').trim().toLowerCase();
        const result = this.diffRows
            .filter((row) => {
                if (this.diffChangesOnly && !row.isDifferent) return false;
                if (this.diffCustomOnly && !row.isCustom) return false;
                if (this.diffHideBothNull && row.isBothNull) return false;
                if (!q) return true;
                return row._searchText ? row._searchText.includes(q) : row.apiName.toLowerCase().includes(q);
            })
            .map((row) => {
                const localizeA = this.displayLocalTime && isIsoDateTimeString(row.valueA);
                const localizeB = this.displayLocalTime && isIsoDateTimeString(row.valueB);
                return {
                    ...row,
                    displayValueA: localizeA ? formatDateTimeForDisplay(row.valueA, true) : row.valueA,
                    displayValueB: localizeB ? formatDateTimeForDisplay(row.valueB, true) : row.valueB,
                    titleA: localizeA ? `Original UTC: ${row.valueA}` : '',
                    titleB: localizeB ? `Original UTC: ${row.valueB}` : ''
                };
            });
        this._filteredDiffCache = {
            diffRows: this.diffRows,
            diffChangesOnly: this.diffChangesOnly,
            diffCustomOnly: this.diffCustomOnly,
            diffHideBothNull: this.diffHideBothNull,
            diffSearchTerm: this.diffSearchTerm,
            displayLocalTime: this.displayLocalTime,
            result
        };
        return result;
    }

    handleDiffSelectChange(event) {
        const side = event.target.dataset.side;
        const val = (event.target.value || '').trim();
        if (!val) return;
        const id18 = isValidSalesforceId(val) ? to18CharId(val) : val;
        if (side === 'left') {
            this.diffLeftRecordId = id18;
        } else if (side === 'right') {
            this.diffRightRecordId = id18;
        }
    }

    handleDiffIdInputChange(event) {
        const side = event.target.dataset.side;
        const val = (event.target.value || '').trim();
        if (side === 'left') {
            this.diffLeftRecordId = val;
        } else if (side === 'right') {
            this.diffRightRecordId = val;
        }
    }

    handleSwapDiffRecords() {
        const prevLeft = this.diffLeftRecordId;
        this.diffLeftRecordId = this.diffRightRecordId;
        this.diffRightRecordId = prevLeft;
        if (isValidSalesforceId(this.diffLeftRecordId) && isValidSalesforceId(this.diffRightRecordId)) {
            this.runConsoleTabsDiff();
        }
    }

    handleToggleDiffChangesOnly() {
        this.diffChangesOnly = !this.diffChangesOnly;
    }

    handleToggleDiffCustomOnly() {
        this.diffCustomOnly = !this.diffCustomOnly;
    }

    handleToggleDiffHideBothNull() {
        this.diffHideBothNull = !this.diffHideBothNull;
    }

    handleDiffSearchChange(event) {
        this.diffSearchTerm = event.target.value || '';
    }

    handleRunDiffClick() {
        this.runConsoleTabsDiff();
    }

    async runConsoleTabsDiff() {
        if (
            typeof this.restRequestFn !== 'function' ||
            typeof this.getObjectDescribeFn !== 'function' ||
            typeof this.resolveObjectNameFn !== 'function'
        ) {
            return;
        }
        if (!isValidSalesforceId(this.diffLeftRecordId) || !isValidSalesforceId(this.diffRightRecordId)) {
            this.diffError = 'Select or enter two valid 15 or 18-character Record IDs to compare.';
            return;
        }

        const idA = to18CharId(this.diffLeftRecordId);
        const idB = to18CharId(this.diffRightRecordId);
        this.diffLeftRecordId = idA;
        this.diffRightRecordId = idB;

        const seq = ++this._diffSeq;
        this.isLoadingDiff = true;
        this.diffError = '';

        try {
            const [objA, objB] = await Promise.all([this.resolveObjectNameFn(idA), this.resolveObjectNameFn(idB)]);
            if (seq !== this._diffSeq) return;
            if (!objA) throw new Error(`Could not resolve SObject type for Record A (${idA}).`);
            if (!objB) throw new Error(`Could not resolve SObject type for Record B (${idB}).`);

            const sameObj = objA === objB;
            const [describeA, describeB, recResA, recResB] = await Promise.all([
                this.getObjectDescribeFn(objA, { useToolingApi: false }),
                sameObj ? Promise.resolve(null) : this.getObjectDescribeFn(objB, { useToolingApi: false }),
                this.restRequestFn(`/sobjects/${encodeURIComponent(objA)}/${encodeURIComponent(idA)}`),
                this.restRequestFn(`/sobjects/${encodeURIComponent(objB)}/${encodeURIComponent(idB)}`)
            ]);
            if (seq !== this._diffSeq) return;

            const resolvedDescB = sameObj ? describeA : describeB;
            const recA = (recResA && recResA.body) || {};
            const recB = (recResB && recResB.body) || {};

            this.diffLeftMeta = { recordId: idA, objectName: objA, label: (describeA && describeA.label) || objA };
            this.diffRightMeta = {
                recordId: idB,
                objectName: objB,
                label: (resolvedDescB && resolvedDescB.label) || objB
            };

            const computed = computeRecordFieldDiff({
                recordA: recA,
                recordB: recB,
                describeA,
                describeB: resolvedDescB
            });
            this.diffRows = computed.rows;
            this.diffSummary = computed.summary;
        } catch (err) {
            if (seq === this._diffSeq) {
                this.diffError = err.message || String(err);
                this.diffRows = [];
            }
        } finally {
            if (seq === this._diffSeq) {
                this.isLoadingDiff = false;
            }
        }
    }

    handleInspectDiffSide(event) {
        const side = event.currentTarget.dataset.side;
        const targetId = side === 'left' ? this.diffLeftRecordId : this.diffRightRecordId;
        if (!targetId || !isValidSalesforceId(targetId)) return;
        const id18 = to18CharId(targetId);
        this.inspectRecordIdInput = id18;
        this.dispatchEvent(new CustomEvent('recordselected', { detail: { recordId: id18 } }));
        this.inspectRecord(id18);
    }

    handleOpenDiffSideSubtab(event) {
        const side = event.currentTarget.dataset.side;
        const targetId = side === 'left' ? this.diffLeftRecordId : this.diffRightRecordId;
        if (!targetId || !isValidSalesforceId(targetId)) return;
        this.dispatchEvent(new CustomEvent('opensubtab', { detail: { recordId: to18CharId(targetId) } }));
    }

    handleExportDiffCsv() {
        const headers = ['Field Label', 'API Name', 'Type', 'Status', 'Record A Value', 'Record B Value'];
        const rows = this.filteredDiffRows.map((r) => [
            r.label,
            r.apiName,
            r.typeLabel,
            r.statusLabel,
            r.valueA,
            r.valueB
        ]);
        const csv = buildCsvString(headers, rows);
        this.triggerDownload(`diff_${this.diffLeftRecordId}_vs_${this.diffRightRecordId}.csv`, csv);
    }

    handleExportDiffJson() {
        const payload = {
            recordA: this.diffLeftMeta || { recordId: this.diffLeftRecordId },
            recordB: this.diffRightMeta || { recordId: this.diffRightRecordId },
            summary: this.diffSummary,
            fields: this.filteredDiffRows.map((r) => ({
                apiName: r.apiName,
                label: r.label,
                status: r.status,
                valueA: r.valueA,
                valueB: r.valueB
            }))
        };
        this.triggerDownload(
            `diff_${this.diffLeftRecordId}_vs_${this.diffRightRecordId}.json`,
            JSON.stringify(payload, null, 2)
        );
    }

    handleRecordFinderObjectChange(event) {
        this.recordFinderObject = (event.target.value || '').trim();
    }

    handleRecordFinderTermChange(event) {
        this.recordFinderTerm = (event.target.value || '').trim();
    }

    get hasRecordFinderResults() {
        return this.recordFinderResults.length > 0;
    }

    async handleFindRecords() {
        if (typeof this.restRequestFn !== 'function') return;
        const obj = (this.recordFinderObject || 'Account').trim();
        const rawTerm = (this.recordFinderTerm || '').trim();
        if (!obj) return;
        this.recordInspectError = '';
        try {
            if (rawTerm.replace(/[^a-zA-Z0-9]/g, '').length >= 2) {
                try {
                    const soslTerm = escapeSoslTerm(rawTerm);
                    const sosl = `FIND {${soslTerm}*} IN NAME FIELDS RETURNING ${obj}(Id, Name ORDER BY LastModifiedDate DESC LIMIT 15)`;
                    const soslRes = await this.restRequestFn(`/search/?q=${encodeURIComponent(sosl)}`);
                    const soslBody = soslRes && soslRes.body;
                    const soslRecords =
                        (soslBody && Array.isArray(soslBody.searchRecords) && soslBody.searchRecords) ||
                        (soslBody && Array.isArray(soslBody.records) && soslBody.records) ||
                        (Array.isArray(soslBody) ? soslBody : []);
                    if (soslRecords.length > 0) {
                        this.recordFinderResults = soslRecords.map((r) => ({
                            Id: r.Id,
                            displayLabel: r.Name || r.Id
                        }));
                        return;
                    }
                } catch {
                    // Fall back to SOQL LIKE query when object does not support SOSL
                }
            }

            const term = escapeSoqlLike(rawTerm);
            const whereClause = term ? `WHERE Name LIKE '%${term}%'` : '';
            const soql = `SELECT Id, Name FROM ${obj} ${whereClause} ORDER BY LastModifiedDate DESC LIMIT 15`;
            const res = await this.restRequestFn(`/query/?q=${encodeURIComponent(soql)}`);
            const records = (res && res.body && res.body.records) || [];
            this.recordFinderResults = records.map((r) => ({
                Id: r.Id,
                displayLabel: r.Name || r.Id
            }));
            if (!records.length) {
                this.showToast('No Matches', `No ${obj} records found matching "${this.recordFinderTerm}".`, 'info');
            }
        } catch {
            try {
                const fallbackSoql = `SELECT Id FROM ${obj} ORDER BY CreatedDate DESC LIMIT 15`;
                const res2 = await this.restRequestFn(`/query/?q=${encodeURIComponent(fallbackSoql)}`);
                const recs2 = (res2 && res2.body && res2.body.records) || [];
                this.recordFinderResults = recs2.map((r) => ({ Id: r.Id, displayLabel: r.Id }));
            } catch (e2) {
                this.recordInspectError = e2.message || String(e2);
            }
        }
    }

    handleSelectFoundRecord(event) {
        const recId = event.currentTarget.dataset.id;
        if (!recId) return;
        const id18 = isValidSalesforceId(recId) ? to18CharId(recId) : recId;
        this.inspectRecordIdInput = id18;
        this.recordFinderResults = [];
        this.dispatchEvent(new CustomEvent('recordselected', { detail: { recordId: id18 } }));
        this.inspectRecord(id18);
    }

    handleJumpToSoqlForInspected() {
        if (!this.inspectedObjectName) return;
        const q = `SELECT Id, CreatedDate, LastModifiedDate FROM ${this.inspectedObjectName} WHERE Id = '${this.inspectedRecordId}'`;
        this.dispatchEvent(new CustomEvent('openquery', { detail: { query: q } }));
    }

    handleExportRecordJson() {
        const exportObj = {
            objectApiName: this.inspectedObjectName,
            recordId: this.inspectedRecordId,
            fields: {}
        };
        this.allRecordFields.forEach((f) => {
            exportObj.fields[f.apiName] = f.rawValue;
        });
        this.triggerDownload(
            `${this.inspectedObjectName}_${this.inspectedRecordId}.json`,
            JSON.stringify(exportObj, null, 2)
        );
    }

    handleExportRecordCsv() {
        const headers = ['Field Label', 'API Name', 'Data Type', 'Value', 'Is Custom', 'Is Updateable', 'Formula'];
        const rows = this.filteredRecordFields.map((f) => [
            f.label,
            f.apiName,
            f.typeLabel,
            f.formattedValue,
            f.isCustom,
            f.isUpdateable,
            f.formula
        ]);
        const csv = buildCsvString(headers, rows);
        this.triggerDownload(`${this.inspectedObjectName}_${this.inspectedRecordId}_fields.csv`, csv);
    }

    handleCopyText(event) {
        const val = event.currentTarget.dataset.copy;
        copyTextToClipboard(val || '').then(() => {
            this.showToast('Copied', 'Copied to clipboard!', 'success');
        });
    }

    triggerDownload(fileName, content) {
        const result = downloadTextFile(fileName, content);
        if (result.ok) {
            this.showToast('Download Started', `Downloading ${fileName}`, 'success');
        } else {
            this.showToast(
                'Download Failed',
                result.error || 'Browser blocked file download. Use Copy instead.',
                'error'
            );
        }
    }

    showToast(title, message, variant = 'info') {
        this.dispatchEvent(new ShowToastEvent({ title, message, variant }));
    }
}
