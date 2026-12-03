const fs = require('fs');
const vm = require('vm');

const csvFile = 'translation-work/fulfulde-translation-worksheet.csv';
const englishFile = 'frontend/assets/js/i18n/en.js';

function parseCSV(text) {
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;

    text = text.replace(/^\uFEFF/, '');

    for (let i = 0; i < text.length; i++) {
        const c = text[i];

        if (quoted) {
            if (c === '"' && text[i + 1] === '"') {
                field += '"';
                i++;
            } else if (c === '"') {
                quoted = false;
            } else {
                field += c;
            }
        } else if (c === '"') {
            quoted = true;
        } else if (c === ',') {
            row.push(field);
            field = '';
        } else if (c === '\n') {
            row.push(field);
            rows.push(row);
            row = [];
            field = '';
        } else if (c !== '\r') {
            field += c;
        }
    }

    if (field || row.length) {
        row.push(field);
        rows.push(row);
    }

    return rows;
}

function loadEnglish() {
    let pack;

    vm.runInNewContext(
        fs.readFileSync(englishFile, 'utf8'),
        {
            window: {
                NPW_I18N: {
                    registerPack: (code, data) => pack = data
                }
            }
        }
    );

    return pack.messages;
}

function placeholders(value) {
    return [...String(value).matchAll(/{{\s*([\w.-]+)\s*}}/g)]
        .map(match => match[1])
        .sort();
}

if (!fs.existsSync(csvFile)) {
    throw new Error('Fulfulde worksheet not found.');
}

const english = loadEnglish();
const rows = parseCSV(fs.readFileSync(csvFile, 'utf8'));

const expectedHeader = [
    'Key',
    'English source',
    'Fulfulde translation',
    'Native speaker review',
    'Reviewer notes'
];

const header = rows.shift();

if (JSON.stringify(header) !== JSON.stringify(expectedHeader)) {
    throw new Error('Worksheet column headings do not match.');
}

const entries = new Map();
const duplicates = [];

for (const row of rows) {
    if (!row[0]) continue;

    const key = row[0];

    if (entries.has(key)) duplicates.push(key);

    entries.set(key, {
        english: row[1] || '',
        translation: row[2] || '',
        review: row[3] || 'Pending'
    });
}

const missing = [];
const empty = [];
const placeholderErrors = [];
const pending = [];
const sourceErrors = [];
const unexpected = [];

for (const [key, source] of Object.entries(english)) {
    const entry = entries.get(key);

    if (!entry) {
        missing.push(key);
        continue;
    }

    if (entry.english !== source) sourceErrors.push(key);

    if (entry.review.trim().toLowerCase() !== 'approved') {
        pending.push(key);
    }

    if (!entry.translation.trim()) {
        empty.push(key);
        continue;
    }

    if (
        JSON.stringify(placeholders(source)) !==
        JSON.stringify(placeholders(entry.translation))
    ) {
        placeholderErrors.push(key);
    }
}

for (const key of entries.keys()) {
    if (!Object.prototype.hasOwnProperty.call(english, key)) {
        unexpected.push(key);
    }
}

console.log('\n===== FULFULDE TRANSLATION VALIDATION =====');
console.log('English source keys:', Object.keys(english).length);
console.log('Worksheet entries:', entries.size);
console.log('Missing keys:', missing.length);
console.log('Duplicate keys:', duplicates.length);
console.log('Empty translations:', empty.length);
console.log('Placeholder errors:', placeholderErrors.length);
console.log('Native-speaker approvals pending:', pending.length);
console.log('Changed English source strings:', sourceErrors.length);
console.log('Unexpected keys:', unexpected.length);

function show(label, values) {
    if (values.length) {
        console.log(`\n${label}:`);
        values.forEach(value => console.log(' - ' + value));
    }
}

show('Missing keys', missing);
show('Duplicate keys', duplicates);
show('Empty translations', empty);
show('Placeholder errors', placeholderErrors);
show('Pending native-speaker approval', pending);
show('Changed English source strings', sourceErrors);
show('Unexpected keys', unexpected);

const failed =
    missing.length ||
    duplicates.length ||
    empty.length ||
    placeholderErrors.length ||
    pending.length ||
    sourceErrors.length ||
    unexpected.length;

console.log('\nRESULT:', failed ? 'NOT READY FOR INTEGRATION' : 'READY FOR INTEGRATION');

process.exitCode = failed ? 1 : 0;
