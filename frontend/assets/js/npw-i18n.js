(function () {
    'use strict';

    const languages = [
        ['en', 'English'],
        ['ha', 'Hausa'],
        ['yo', 'Yoruba'],
        ['ig', 'Igbo'],
        ['kr', 'Kanuri'],
        ['pcm', 'Nigerian Pidgin'],
        ['ff', 'Fulfulde'],
        ['tiv', 'Tiv'],
        ['ibb', 'Ibibio'],
        ['efi', 'Efik'],
        ['bin', 'Edo (Bini)'],
        ['nup', 'Nupe'],
        ['gbr', 'Gbagyi (Gwari)'],
        ['idoma', 'Idoma'],
        ['igl', 'Igala'],
        ['ij', 'Izon (Ijaw)'],
        ['urh', 'Urhobo'],
        ['its', 'Itsekiri'],
        ['igb', 'Ebira'],
        ['bom', 'Berom'],
        ['jbu', 'Jukun'],
        ['yer', 'Tarok'],
        ['mrt', 'Margi'],
        ['anc', 'Ngas'],
        ['alj', 'Goemai'],
        ['bcy', 'Bachama (Bwatiye)']
    ];

    const packs = {
        en: {
            direction: 'ltr',
            status: 'Complete',
            messages: {}
        }
    };

    const storageKey = 'npw_language';
    const loaded = new Set(['en']);
    const loading = {};

    function getLanguage() {
        const saved = localStorage.getItem(storageKey);

        return languages.some(item => item[0] === saved)
            ? saved
            : 'en';
    }

    function getPack(code) {
        return packs[code] || packs.en;
    }

    function translate(key, variables = {}) {
        const pack = getPack(getLanguage());
        const english = packs.en.messages;

        let value =
            pack.messages[key] ||
            english[key] ||
            key;

        Object.entries(variables).forEach(([name, replacement]) => {
            value = value.replaceAll(
                '{{' + name + '}}',
                String(replacement)
            );
        });

        return value;
    }

    function applyLanguage() {
        const code = getLanguage();
        const pack = getPack(code);
        const english = packs.en.messages;

        document.documentElement.lang = code;
        document.documentElement.dir = pack.direction || 'ltr';

        document.querySelectorAll('[data-i18n]').forEach(element => {
            const key = element.getAttribute('data-i18n');

            const value =
                pack.messages[key] ||
                english[key];

            if (value) {
                element.textContent = value;
            }
        });

        document.querySelectorAll('[data-i18n-placeholder]').forEach(element => {
            const key = element.getAttribute('data-i18n-placeholder');

            const value =
                pack.messages[key] ||
                english[key];

            if (value) {
                element.placeholder = value;
            }
        });

        document.dispatchEvent(
            new CustomEvent('npw:languageChanged', {
                detail: { language: code }
            })
        );

        const status = document.getElementById('languageStatus');

        if (status) {
            status.textContent =
                pack.status === 'Complete'
                    ? 'Language selected'
                    : 'Some translations are still being prepared. Untranslated text appears in English.';
        }
    }

    function loadPack(code) {
        if (loaded.has(code)) {
            return Promise.resolve();
        }

        if (loading[code]) {
            return loading[code];
        }

        loading[code] = new Promise((resolve, reject) => {
            const script = document.createElement('script');

            script.src = '/assets/js/i18n/' +
                encodeURIComponent(code) + '.js';

            script.onload = () => {
                if (packs[code]) {
                    loaded.add(code);
                    resolve();
                } else {
                    reject(new Error('Translation pack did not register: ' + code));
                }
            };

            script.onerror = () => {
                reject(new Error('Unable to load translation: ' + code));
            };

            document.head.appendChild(script);
        }).finally(() => {
            delete loading[code];
        });

        return loading[code];
    }

    function createSelector() {
        if (document.getElementById('npwLanguage')) {
            return;
        }

        const container = document.createElement('div');

        container.className = 'npw-language-control';

        container.style.cssText =
            'background:#edf4fc;padding:14px;border-radius:9px;' +
            'margin-bottom:18px;';

        const label = document.createElement('label');

        label.htmlFor = 'npwLanguage';
        label.textContent = 'Choose your language';

        const select = document.createElement('select');

        select.id = 'npwLanguage';

        select.style.cssText =
            'width:100%;padding:12px;margin-top:7px;';

        languages.forEach(([code, name]) => {
            const option = document.createElement('option');

            option.value = code;
            option.textContent = name;

            select.appendChild(option);
        });

        select.value = getLanguage();

        select.addEventListener('change', async () => {
            const code = select.value;

            localStorage.setItem(storageKey, code);
            select.disabled = true;

            try {
                await loadPack(code);
                applyLanguage();
            } catch (error) {
                console.error(error);

                localStorage.setItem(storageKey, 'en');
                select.value = 'en';

                applyLanguage();

                const status = document.getElementById('languageStatus');

                if (status) {
                    status.textContent =
                        'Unable to load this translation. English is displayed.';
                }
            } finally {
                select.disabled = false;
            }
        });

        const status = document.createElement('p');

        status.id = 'languageStatus';
        status.className = 'muted';
        status.style.marginBottom = '0';

        container.append(label, select, status);

        const main = document.querySelector('main');

        if (main) {
            main.insertBefore(container, main.firstChild);
        }
    }

    window.NPW_I18N = {
        languages,
        packs,

        t: translate,
        apply: applyLanguage,
        getLanguage,

        loadPack,

        registerPack(code, pack) {
            if (!languages.some(item => item[0] === code)) {
                throw new Error('Unsupported language: ' + code);
            }

            packs[code] = {
                direction: pack.direction || 'ltr',
                status: pack.status || 'Draft',
                messages: pack.messages || {}
            };

            applyLanguage();
        }
    };

    function initialize() {
        createSelector();
        applyLanguage();

        const selected = getLanguage();

        if (selected !== 'en') {
            loadPack(selected).then(applyLanguage).catch(error => {
                console.warn('Language loading:', error.message);
                localStorage.setItem(storageKey, 'en');

                const select = document.getElementById('npwLanguage');
                if (select) select.value = 'en';

                applyLanguage();

                const status = document.getElementById('languageStatus');
                if (status) {
                    status.textContent =
                        'Unable to load this translation. English is displayed.';
                }
            });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initialize);
    } else {
        initialize();
    }

})();
