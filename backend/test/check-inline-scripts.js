'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..', '..');
const htmlFiles = [
    path.join(root, 'frontend', 'incidents.html'),
    path.join(root, 'frontend', 'admin-incidents.html')
];

let checked = 0;
for (const filename of htmlFiles) {
    const html = fs.readFileSync(filename, 'utf8');
    const scripts = html.matchAll(/<script\\b([^>]*)>([\\s\\S]*?)<\\/script\\s*>/gi);

    for (const match of scripts) {
        if (/\\bsrc\\s*=/.test(match[1])) continue;
        const source = match[2].trim();
        if (!source) continue;
        new vm.Script(source, { filename: filename + ':inline-script-' + (++checked) });
    }
}
if (!checked) throw new Error('No inline scripts were checked.');
console.log('Checked ' + checked + ' inline browser script(s) for syntax errors.');
