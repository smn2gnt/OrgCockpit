'use strict';

const { defineConfig } = require('eslint/config');
const salesforceLwcConfig = require('@salesforce/eslint-config-lwc/recommended');
const eslintConfigPrettier = require('eslint-config-prettier/flat');

module.exports = defineConfig([
    {
        files: ['force-app/main/default/lwc/**/*.js'],
        extends: [salesforceLwcConfig]
    },
    eslintConfigPrettier
]);
