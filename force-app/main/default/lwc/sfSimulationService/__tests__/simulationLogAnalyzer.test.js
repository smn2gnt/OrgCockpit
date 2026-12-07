import { analyzeSimulationLog } from '../simulationLogAnalyzer';

const SAMPLE_LOG = [
    '66.0 APEX_CODE,FINEST;APEX_PROFILING,INFO;CALLOUT,INFO;DB,INFO;SYSTEM,DEBUG;VALIDATION,INFO;VISUALFORCE,NONE;WORKFLOW,FINER',
    '10:00:00.001 (1000000)|EXECUTION_STARTED',
    '10:00:00.002 (2000000)|USER_DEBUG|[10]|INFO|Pre-simulation noise',
    '10:00:00.003 (3000000)|USER_DEBUG|[12]|INFO|ORGCOCKPIT_SIM_BEGIN:SIM_123',
    '10:00:00.004 (4000000)|CODE_UNIT_STARTED|[EXTERNAL]|01q000000000001|AccountTrigger on Account trigger event BeforeUpdate for [001000000000001]',
    '10:00:00.005 (5000000)|VARIABLE_ASSIGNMENT|[14]|acc.Description|"Updated by Apex"|0x1234',
    '10:00:00.006 (6000000)|SOQL_EXECUTE_BEGIN|[16]|Aggregations:0|SELECT Id FROM Contact WHERE AccountId = :accId',
    '10:00:00.008 (8000000)|SOQL_EXECUTE_END|[16]|Rows:3',
    '10:00:00.009 (9000000)|DML_BEGIN|[18]|Op:Update|Type:Contact|Rows:3',
    '10:00:00.012 (12000000)|DML_END|[18]',
    '10:00:00.013 (13000000)|CODE_UNIT_FINISHED|AccountTrigger on Account trigger event BeforeUpdate for [001000000000001]',
    '10:00:00.014 (14000000)|VALIDATION_RULE|03d000000000001|Require_Industry',
    '10:00:00.014 (14500000)|VALIDATION_FORMULA|ISBLANK(TEXT(Industry))|Industry=Technology',
    '10:00:00.015 (15000000)|VALIDATION_PASS',
    '10:00:00.016 (16000000)|FLOW_START_INTERVIEW_BEGIN|300000000000001|Account_Tier_Flow',
    '10:00:00.017 (17000000)|FLOW_ELEMENT_BEGIN|300000000000001|Assignment|Set_Tier',
    '10:00:00.018 (18000000)|FLOW_VALUE_ASSIGNMENT|300000000000001|$Record.Tier__c|Enterprise',
    '10:00:00.019 (19000000)|FLOW_START_INTERVIEW_END|300000000000001|Account_Tier_Flow',
    '10:00:00.020 (20000000)|WF_FIELD_UPDATE|[Account: 001000000000001]|Field:Priority__c|Value:High|Id:04Y000000000001|Name:Set_High_Priority',
    '10:00:00.021 (21000000)|USER_DEBUG|[25]|DEBUG|Custom trigger debug message',
    '10:00:00.022 (22000000)|USER_DEBUG|[30]|INFO|ORGCOCKPIT_SIM_END:SIM_123',
    '10:00:00.025 (25000000)|SOQL_EXECUTE_BEGIN|[40]|Aggregations:0|SELECT Id, Name FROM Account WHERE Id IN :ids',
    '10:00:00.026 (26000000)|SOQL_EXECUTE_END|[40]|Rows:1',
    '10:00:00.030 (30000000)|EXECUTION_FINISHED'
].join('\n');

describe('simulationLogAnalyzer', () => {
    it('slices between SIM_BEGIN and SIM_END markers and extracts automation, cascading DML, and field attributions', () => {
        const analysis = analyzeSimulationLog(SAMPLE_LOG, {
            txId: 'SIM_123',
            objectApiName: 'Account'
        });

        expect(analysis.hasLog).toBe(true);
        expect(analysis.matchedTxId).toBe(true);
        expect(analysis.lowWorkflowLevelHint).toBe(false);

        expect(analysis.summary.triggersCount).toBe(1);
        expect(analysis.summary.flowsCount).toBe(1);
        expect(analysis.summary.validationPassCount).toBe(1);
        expect(analysis.summary.cascadingDmlCount).toBe(1);
        expect(analysis.summary.otherObjectDmlCount).toBe(1);
        // Only the SOQL inside the slice should be counted (not the post-SIM_END simulator re-query!)
        expect(analysis.summary.soqlCount).toBe(1);
        expect(analysis.summary.debugCount).toBe(1);

        expect(analysis.cascadingDml[0]).toMatchObject({
            op: 'Update',
            sobjectType: 'Contact',
            rows: 3,
            isOtherObject: true
        });
        expect(analysis.debugLines[0].message).toBe('Custom trigger debug message');
        expect(analysis.fieldAttributions.get('description')[0]).toMatchObject({
            sourceType: 'Apex',
            sourceName: 'AccountTrigger'
        });
        expect(analysis.fieldAttributions.get('tier__c')[0]).toMatchObject({
            sourceType: 'Flow',
            sourceName: 'Account_Tier_Flow',
            value: 'Enterprise'
        });
        expect(analysis.fieldAttributions.get('priority__c')[0]).toMatchObject({
            sourceType: 'Workflow',
            sourceName: 'Set_High_Priority',
            value: 'High'
        });
        expect(analysis.relatedDmlTargets).toEqual([
            expect.objectContaining({ objectApiName: 'Contact', operations: ['Update'], totalRows: 3 })
        ]);
    });

    it('extracts logRelatedRecords from triggers on related objects and cross-object WF_FIELD_UPDATE', () => {
        const logWithRelated = [
            '66.0 APEX_CODE,FINEST;WORKFLOW,FINER',
            '10:00:00.001 (1000000)|USER_DEBUG|[1]|INFO|ORGCOCKPIT_SIM_BEGIN:SIM_REL',
            '10:00:00.002 (2000000)|DML_BEGIN|[10]|Op:Insert|Type:Task|Rows:1',
            '10:00:00.003 (3000000)|CODE_UNIT_STARTED|[EXTERNAL]|01q000000000002|TaskTrigger on Task trigger event BeforeInsert for [00T000000000001]',
            '10:00:00.004 (4000000)|CODE_UNIT_FINISHED|TaskTrigger on Task trigger event BeforeInsert for [00T000000000001]',
            '10:00:00.005 (5000000)|DML_END|[10]',
            '10:00:00.006 (6000000)|WF_FIELD_UPDATE|[Opportunity: 006000000000001]|Field:StageName|Value:Closed Won|Id:04Y000000000002|Name:Sync_Opp_Stage',
            '10:00:00.007 (7000000)|USER_DEBUG|[20]|INFO|ORGCOCKPIT_SIM_END:SIM_REL'
        ].join('\n');

        const analysis = analyzeSimulationLog(logWithRelated, {
            txId: 'SIM_REL',
            objectApiName: 'Account'
        });

        expect(analysis.relatedDmlTargets).toEqual([
            expect.objectContaining({ objectApiName: 'Task', operations: ['Insert'], totalRows: 1 })
        ]);
        expect(analysis.logRelatedRecords).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    objectApiName: 'Task',
                    recordId: '00T000000000001',
                    action: 'Inserted'
                }),
                expect.objectContaining({
                    objectApiName: 'Opportunity',
                    recordId: '006000000000001',
                    action: 'Updated',
                    changedFields: expect.arrayContaining([
                        expect.objectContaining({ apiName: 'StageName', afterValue: 'Closed Won' })
                    ])
                })
            ])
        );
    });

    it('returns empty analysis for blank log', () => {
        const res = analyzeSimulationLog('');
        expect(res.hasLog).toBe(false);
    });
});
