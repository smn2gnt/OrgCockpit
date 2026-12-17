const { jestConfig } = require('@salesforce/sfdx-lwc-jest/config');

module.exports = {
    ...jestConfig,
    coverageProvider: 'v8',
    modulePathIgnorePatterns: ['<rootDir>/.localdevserver'],
    moduleNameMapper: {
        '^c/sfToolbarStyles$': '<rootDir>/force-app/main/default/lwc/sfToolbarStyles/sfToolbarStyles.css',
        '^lightning/navigation$': '<rootDir>/force-app/test/jest-mocks/lightning/navigation',
        '^lightning/platformUtilityBarApi$': '<rootDir>/force-app/test/jest-mocks/lightning/platformUtilityBarApi',
        '^lightning/platformWorkspaceApi$': '<rootDir>/force-app/test/jest-mocks/lightning/platformWorkspaceApi'
    }
};
