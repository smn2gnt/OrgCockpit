import { LightningElement, api, track } from 'lwc';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import evaluateFormulaApex from '@salesforce/apex/OrgCockpitFormulaController.evaluateFormula';
import {
    copyTextToClipboard,
    downloadTextFile,
    formatDateTimeForDisplay,
    isIsoDateTimeString,
    isValidSalesforceId,
    to18CharId
} from 'c/orgCockpitService';
import {
    FORMULA_FUNCTION_SNIPPETS,
    FORMULA_RETURN_TYPES,
    MAX_FORMULA_LENGTH,
    buildFormulaResultsCsv,
    normalizeFieldsForPicker,
    parseFormulaEvalResponse
} from './formulaPlaygroundHelper';

export default class SfFormulaPlayground extends LightningElement {
    _objectApiName = '';
    _recordId = '';
    _soqlRecordIds = [];
    _initialFormula = '';
    _fieldsMetadata = [];
    _draftFieldOverrides = {};

    @api objectLabel = '';
    @api showCloseButton = false;
    @api displayLocalTime = false;
    @api evaluateFormulaFn;

    @api
    get objectApiName() {
        return this._objectApiName;
    }
    set objectApiName(val) {
        const next = val ? String(val).trim() : '';
        if (next !== this._objectApiName) {
            this._objectApiName = next;
            this.evalResult = null;
            this.evalError = '';
        }
    }

    @api
    get recordId() {
        return this._recordId;
    }
    set recordId(val) {
        const clean = val ? String(val).trim() : '';
        this._recordId = isValidSalesforceId(clean) ? to18CharId(clean) : clean;
        if (this._recordId && !this._soqlRecordIds.length) {
            this.targetMode = 'record';
        }
    }

    @api
    get soqlRecordIds() {
        return this._soqlRecordIds;
    }
    set soqlRecordIds(val) {
        const next = Array.isArray(val) ? val.filter((id) => isValidSalesforceId(id)).slice(0, 200) : [];
        this._soqlRecordIds = next;
        if (next.length > 0 && this.targetMode !== 'record') {
            this.targetMode = 'recordIds';
        }
    }

    @api
    get fieldsMetadata() {
        return this._fieldsMetadata;
    }
    set fieldsMetadata(val) {
        this._fieldsMetadata = Array.isArray(val) ? val : [];
        this._pickerFields = normalizeFieldsForPicker(this._fieldsMetadata);
    }

    @api
    get draftFieldOverrides() {
        return this._draftFieldOverrides;
    }
    set draftFieldOverrides(val) {
        this._draftFieldOverrides = val && typeof val === 'object' ? { ...val } : {};
    }

    @api
    get initialFormula() {
        return this._initialFormula;
    }
    set initialFormula(val) {
        const next = val === null || val === undefined ? '' : String(val);
        if (next && next !== this._initialFormula) {
            this._initialFormula = next;
            this.formulaText = next;
            this._syncEditorDom = true;
        }
    }

    @api
    async loadFormula(formulaText, { autoEvaluate = false } = {}) {
        const next = formulaText === null || formulaText === undefined ? '' : String(formulaText);
        this.formulaText = next;
        this._syncEditorDom = true;
        if (autoEvaluate && next.trim() && this._objectApiName) {
            await this.runEvaluation({ validateOnly: false });
        }
    }

    @track formulaText = '';
    @track returnType = 'AUTO';
    @track parseAsTemplate = false;
    @track treatNumericNullAsZero = true;
    @track applyDraftOverrides = true;
    @track targetMode = 'soql';
    @track manualRecordIdInput = '';
    @track whereClauseInput = '';
    @track limitCountInput = 20;
    @track fieldPickerFilter = '';
    @track batchResultSearch = '';

    @track isEvaluating = false;
    @track evalError = '';
    @track evalResult = null;

    _pickerFields = [];
    _syncEditorDom = false;
    _evalSeq = 0;

    connectedCallback() {
        if (this._recordId) {
            this.targetMode = 'record';
        } else if (this._soqlRecordIds.length > 0) {
            this.targetMode = 'recordIds';
        } else {
            this.targetMode = 'soql';
        }
    }

    renderedCallback() {
        if (this._syncEditorDom) {
            const ta = this.template.querySelector('.formula-editor-textarea');
            if (ta) {
                ta.value = this.formulaText || '';
                this._syncEditorDom = false;
            }
        }
    }

    get returnTypeOptions() {
        return FORMULA_RETURN_TYPES.map((opt) => ({
            ...opt,
            selected: opt.value === this.returnType
        }));
    }

    get functionSnippets() {
        return FORMULA_FUNCTION_SNIPPETS;
    }

    get hasCurrentRecordContext() {
        return Boolean(this._recordId);
    }

    get hasSoqlBatchContext() {
        return this._soqlRecordIds.length > 0;
    }

    get soqlBatchModeLabel() {
        return `SOQL Results (${this._soqlRecordIds.length})`;
    }

    get templateModeLabel() {
        return 'Template Mode ({!Field})';
    }

    get draftOverrideEntries() {
        return Object.entries(this._draftFieldOverrides || {});
    }

    get hasDraftOverrides() {
        return this.targetMode === 'record' && this.draftOverrideEntries.length > 0;
    }

    get draftOverridesToggleLabel() {
        return `Apply ${this.draftOverrideEntries.length} Unsaved Draft Edit(s)`;
    }

    get isTargetRecordMode() {
        return this.targetMode === 'record';
    }
    get isTargetRecordIdsMode() {
        return this.targetMode === 'recordIds';
    }
    get isTargetSoqlMode() {
        return this.targetMode === 'soql';
    }
    get isTargetManualRecordMode() {
        return this.targetMode === 'manualRecord';
    }

    get chipTargetRecordClass() {
        return `oc-seg-item ${this.isTargetRecordMode ? 'active' : ''}`;
    }
    get chipTargetRecordIdsClass() {
        return `oc-seg-item ${this.isTargetRecordIdsMode ? 'active' : ''}`;
    }
    get chipTargetSoqlClass() {
        return `oc-seg-item ${this.isTargetSoqlMode ? 'active' : ''}`;
    }
    get chipTargetManualRecordClass() {
        return `oc-seg-item ${this.isTargetManualRecordMode ? 'active' : ''}`;
    }

    get formulaCharCount() {
        return (this.formulaText || '').length;
    }

    get charCountLabel() {
        return `${this.formulaCharCount} / ${MAX_FORMULA_LENGTH}`;
    }

    get charCountClass() {
        return this.formulaCharCount > MAX_FORMULA_LENGTH ? 'type-badge error' : 'type-badge';
    }

    get isEvaluateDisabled() {
        return this.isEvaluating || !this._objectApiName || !String(this.formulaText || '').trim();
    }

    get filteredPickerFields() {
        const q = String(this.fieldPickerFilter || '')
            .trim()
            .toLowerCase();
        const source = this._pickerFields;
        const matched = !q
            ? source
            : source.filter((f) => f.apiName.toLowerCase().includes(q) || f.label.toLowerCase().includes(q));
        return matched.slice(0, 40);
    }

    get hasPickerFields() {
        return this._pickerFields.length > 0;
    }

    get hasEvalResult() {
        return !this.isEvaluating && Boolean(this.evalResult);
    }

    get hasCompileError() {
        return Boolean(this.evalResult && this.evalResult.valid === false && this.evalResult.compileError);
    }

    get isValidEvalResult() {
        return Boolean(this.evalResult && this.evalResult.valid === true);
    }

    get resolvedReturnTypeLabel() {
        if (!this.evalResult || !this.evalResult.returnType) return '';
        return this.evalResult.autoDetected
            ? `${this.evalResult.returnType} (Auto-Detected)`
            : this.evalResult.returnType;
    }

    get referencedFieldMetaList() {
        return Array.isArray(this.evalResult?.referencedFieldMeta) ? this.evalResult.referencedFieldMeta : [];
    }

    get hasReferencedFields() {
        return this.referencedFieldMetaList.length > 0;
    }

    get referencedFieldNames() {
        return Array.isArray(this.evalResult?.referencedFields) ? this.evalResult.referencedFields : [];
    }

    get isSingleRecordResultView() {
        return (
            this.isValidEvalResult &&
            (this.targetMode === 'record' || this.targetMode === 'manualRecord') &&
            Array.isArray(this.evalResult.rows) &&
            this.evalResult.rows.length === 1
        );
    }

    get singleResultRow() {
        return this.isSingleRecordResultView ? this.evalResult.rows[0] : null;
    }

    get singleResultDisplay() {
        const row = this.singleResultRow;
        if (!row) return '';
        if (row.error) return `Error: ${row.error}`;
        if (row.isNull || row.formattedValue === '') return '(null)';
        const raw = String(row.formattedValue);
        return this.displayLocalTime && isIsoDateTimeString(raw) ? formatDateTimeForDisplay(raw, true) : raw;
    }

    get singleResultValueClass() {
        const row = this.singleResultRow;
        if (row && row.error) return 'fp-result-value fp-result-error';
        if (row && row.isNull) return 'fp-result-value fp-result-null';
        return 'fp-result-value';
    }

    get singleResultReferencedBreakdown() {
        const row = this.singleResultRow;
        if (!row) return [];
        const overrides = this.applyDraftOverrides && this.hasDraftOverrides ? this._draftFieldOverrides : {};
        return this.referencedFieldMetaList.map((fm) => {
            const val = row.referencedValues ? row.referencedValues[fm.apiName] : '';
            const hasOverride = Object.prototype.hasOwnProperty.call(overrides, fm.apiName);
            return {
                apiName: fm.apiName,
                label: fm.label || fm.apiName,
                type: fm.type || '',
                value: val === undefined || val === null || val === '' ? '(null)' : String(val),
                hasOverride
            };
        });
    }

    get hasBatchResultRows() {
        return this.isValidEvalResult && !this.isSingleRecordResultView && Array.isArray(this.evalResult.rows);
    }

    get filteredBatchRows() {
        const rows = Array.isArray(this.evalResult?.rows) ? this.evalResult.rows : [];
        const refFields = this.referencedFieldNames;
        const q = String(this.batchResultSearch || '')
            .trim()
            .toLowerCase();

        return rows
            .filter((r) => {
                if (!q) return true;
                const refText = refFields.map((rf) => String(r.referencedValues?.[rf] ?? '')).join(' ');
                return `${r.recordId} ${r.displayName} ${r.formattedValue} ${r.error || ''} ${refText}`
                    .toLowerCase()
                    .includes(q);
            })
            .map((r) => ({
                ...r,
                hasValidId: isValidSalesforceId(r.recordId),
                displayResult: r.error
                    ? `Error: ${r.error}`
                    : r.isNull
                      ? '(null)'
                      : this.displayLocalTime && isIsoDateTimeString(String(r.formattedValue))
                        ? formatDateTimeForDisplay(String(r.formattedValue), true)
                        : String(r.formattedValue),
                resultCellClass: r.error ? 'mono slds-text-color_error' : 'mono fp-batch-result-cell',
                refCells: refFields.map((rf) => ({
                    col: rf,
                    value:
                        r.referencedValues && r.referencedValues[rf] !== undefined && r.referencedValues[rf] !== null
                            ? String(r.referencedValues[rf])
                            : ''
                }))
            }));
    }

    get evalSummary() {
        return (
            this.evalResult?.summary || {
                evaluatedCount: 0,
                nullCount: 0,
                errorCount: 0,
                durationMs: 0,
                cpuTimeMs: 0,
                queriesUsed: 0
            }
        );
    }

    handleTargetModeChange(event) {
        const mode = event.currentTarget.dataset.mode;
        if (mode) {
            this.targetMode = mode;
        }
    }

    handleReturnTypeChange(event) {
        this.returnType = event.target.value || 'AUTO';
    }

    handleToggleTemplateMode(event) {
        this.parseAsTemplate = Boolean(event.target.checked);
        if (this.parseAsTemplate) {
            this.returnType = 'STRING';
        }
    }

    handleToggleNullAsZero(event) {
        this.treatNumericNullAsZero = Boolean(event.target.checked);
    }

    handleToggleApplyDraftOverrides(event) {
        this.applyDraftOverrides = Boolean(event.target.checked);
    }

    handleManualRecordIdChange(event) {
        this.manualRecordIdInput = (event.target.value || '').trim();
    }

    handleWhereClauseChange(event) {
        this.whereClauseInput = event.target.value || '';
    }

    handleLimitCountChange(event) {
        const val = Number(event.target.value);
        this.limitCountInput = Number.isFinite(val) ? Math.min(200, Math.max(1, Math.round(val))) : 20;
    }

    handleFieldPickerFilterChange(event) {
        this.fieldPickerFilter = event.target.value || '';
    }

    handleBatchResultSearchChange(event) {
        this.batchResultSearch = event.target.value || '';
    }

    handleFormulaInput(event) {
        this.formulaText = event.target.value || '';
    }

    handleFormulaKeyDown(event) {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault();
            if (!this.isEvaluateDisabled) {
                this.handleEvaluateClick();
            }
        }
    }

    insertSnippetAtCursor(snippet) {
        const ta = this.template.querySelector('.formula-editor-textarea');
        const current = this.formulaText || '';
        if (!ta || typeof ta.selectionStart !== 'number') {
            this.formulaText = current ? `${current} ${snippet}` : snippet;
            this._syncEditorDom = true;
            return;
        }
        const start = ta.selectionStart;
        const end = ta.selectionEnd ?? start;
        this.formulaText = current.slice(0, start) + snippet + current.slice(end);
        this._syncEditorDom = true;
    }

    handleInsertField(event) {
        const apiName = event.currentTarget.dataset.field;
        if (apiName) {
            this.insertSnippetAtCursor(apiName);
        }
    }

    handleInsertFunction(event) {
        const snippet = event.currentTarget.dataset.snippet;
        if (snippet) {
            this.insertSnippetAtCursor(snippet);
        }
    }

    handleClearFormula() {
        this.formulaText = '';
        this.evalResult = null;
        this.evalError = '';
        this._syncEditorDom = true;
    }

    handleEvaluateClick() {
        this.runEvaluation({ validateOnly: false });
    }

    handleValidateOnlyClick() {
        this.runEvaluation({ validateOnly: true });
    }

    async runEvaluation({ validateOnly = false } = {}) {
        const formula = String(this.formulaText || '').trim();
        if (!formula || !this._objectApiName) return;

        let mode = validateOnly ? 'validateOnly' : this.targetMode;
        let resolvedRecordId = '';
        if (!validateOnly) {
            if (this.targetMode === 'record') {
                resolvedRecordId = this._recordId;
            } else if (this.targetMode === 'manualRecord') {
                if (!isValidSalesforceId(this.manualRecordIdInput)) {
                    this.evalError = 'Enter a valid 15 or 18-character Salesforce Record ID.';
                    return;
                }
                mode = 'record';
                resolvedRecordId = to18CharId(this.manualRecordIdInput);
            }
        }

        const seq = ++this._evalSeq;
        this.isEvaluating = true;
        this.evalError = '';

        try {
            const payload = {
                objectApiName: this._objectApiName,
                formula,
                returnType: this.returnType,
                parseAsTemplate: Boolean(this.parseAsTemplate),
                treatNumericNullAsZero: Boolean(this.treatNumericNullAsZero),
                mode,
                recordId: resolvedRecordId,
                recordIds: this.targetMode === 'recordIds' ? this._soqlRecordIds : [],
                whereClause: this.whereClauseInput || '',
                limitCount: this.limitCountInput || 20,
                fieldOverrides:
                    mode === 'record' && this.applyDraftOverrides && this.hasDraftOverrides
                        ? this._draftFieldOverrides
                        : {}
            };

            const invoker = typeof this.evaluateFormulaFn === 'function' ? this.evaluateFormulaFn : evaluateFormulaApex;
            const rawRes = await invoker({ requestJson: JSON.stringify(payload) });
            if (seq !== this._evalSeq) return;
            this.evalResult = parseFormulaEvalResponse(rawRes);
        } catch (err) {
            if (seq === this._evalSeq) {
                this.evalError = (err && err.body && err.body.message) || (err && err.message) || String(err);
                this.evalResult = null;
            }
        } finally {
            if (seq === this._evalSeq) {
                this.isEvaluating = false;
            }
        }
    }

    handleCopySingleResult() {
        const row = this.singleResultRow;
        if (!row) return;
        copyTextToClipboard(row.formattedValue ?? '').then(() => {
            this.dispatchEvent(
                new ShowToastEvent({ title: 'Copied', message: 'Formula result copied!', variant: 'success' })
            );
        });
    }

    handleExportCsv() {
        if (!this.evalResult) return;
        const csv = buildFormulaResultsCsv(this.evalResult);
        const res = downloadTextFile(`${this._objectApiName || 'SObject'}_formula_eval_${Date.now()}.csv`, csv);
        if (!res.ok) {
            this.dispatchEvent(new ShowToastEvent({ title: 'Download Failed', message: res.error, variant: 'error' }));
        }
    }

    handleExportJson() {
        if (!this.evalResult) return;
        const res = downloadTextFile(
            `${this._objectApiName || 'SObject'}_formula_eval_${Date.now()}.json`,
            JSON.stringify(this.evalResult, null, 2)
        );
        if (!res.ok) {
            this.dispatchEvent(new ShowToastEvent({ title: 'Download Failed', message: res.error, variant: 'error' }));
        }
    }

    handleInspectRecord(event) {
        const recId = event.currentTarget.dataset.id;
        if (!recId) return;
        this.dispatchEvent(new CustomEvent('inspectrecord', { detail: { recordId: recId } }));
    }

    handleClose() {
        this.dispatchEvent(new CustomEvent('close'));
    }
}
