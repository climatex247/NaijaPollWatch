const geo = require('nigeria-inec-geo');

function registerGeoRoutes(app, options = {}) {
    const pool = options.pool || null;

    app.get('/api/geo/states', (req, res) => {
        try {
            const result = geo.states().map(item => ({
                code: item.code,
                name: item.name
            }));

            res.json({
                success: true,
                count: result.length,
                states: result
            });
        } catch (error) {
            console.error('States lookup failed:', error.message);
            res.status(500).json({
                success: false,
                message: 'Unable to load states.'
            });
        }
    });

    app.get('/api/geo/lgas', (req, res) => {
        try {
            const { stateCode } = req.query;

            if (!stateCode) {
                return res.status(400).json({
                    success: false,
                    message: 'State code is required.'
                });
            }

            const state = geo.states().find(
                item => item.code === stateCode
            );

            if (!state) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid state code.'
                });
            }

            const result = geo.lgas({
                state: state.name
            }).map(item => ({
                code: item.code,
                name: item.name,
                stateCode: item.state_code
            }));

            res.json({
                success: true,
                count: result.length,
                lgas: result
            });
        } catch (error) {
            console.error('LGA lookup failed:', error.message);
            res.status(500).json({
                success: false,
                message: 'Unable to load LGAs.'
            });
        }
    });

    app.get('/api/geo/wards', (req, res) => {
        try {
            const { stateCode, lgaCode } = req.query;

            if (!stateCode || !lgaCode) {
                return res.status(400).json({
                    success: false,
                    message: 'State and LGA codes are required.'
                });
            }

            const state = geo.states().find(
                item => item.code === stateCode
            );

            if (!state) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid state code.'
                });
            }

            const lga = geo.lgas({
                state: state.name
            }).find(item => item.code === lgaCode);

            if (!lga) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid LGA code.'
                });
            }

            const result = geo.wards({
                state: state.name,
                lga: lga.name
            }).map(item => ({
                code: item.code,
                name: item.name,
                stateCode: item.state_code,
                lgaCode: item.lga_code
            }));

            res.json({
                success: true,
                count: result.length,
                wards: result
            });
        } catch (error) {
            console.error('Ward lookup failed:', error.message);
            res.status(500).json({
                success: false,
                message: 'Unable to load wards.'
            });
        }
    });

    app.get('/api/geo/polling-units', (req, res) => {
        try {
            const {
                stateCode,
                lgaCode,
                wardCode
            } = req.query;

            if (!stateCode || !lgaCode || !wardCode) {
                return res.status(400).json({
                    success: false,
                    message: 'State, LGA and Ward codes are required.'
                });
            }

            const state = geo.states().find(
                item => item.code === stateCode
            );

            if (!state) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid state code.'
                });
            }

            const lga = geo.lgas({
                state: state.name
            }).find(item => item.code === lgaCode);

            if (!lga) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid LGA code.'
                });
            }

            const ward = geo.wards({
                state: state.name,
                lga: lga.name
            }).find(item => item.code === wardCode);

            if (!ward) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid ward code.'
                });
            }

            const result = geo.pollingUnits({
                state: state.name,
                lga: lga.name,
                ward: ward.name
            }).map(item => ({
                code: item.code,
                name: item.name,
                location: item.location,
                fullCode: item.full_code,
                portalId: item.portal_id
            }));

            res.json({
                success: true,
                count: result.length,
                pollingUnits: result
            });
        } catch (error) {
            console.error('Polling unit lookup failed:', error.message);
            res.status(500).json({
                success: false,
                message: 'Unable to load polling units.'
            });
        }
    });



    // Geographic map deployment marker: admin polling-unit search and OSRM route UI are deployed with this backend revision.
// Map register-search safety: searches must preserve unmapped units without inventing coordinates.
// INEC CVR polling-unit hierarchy and locator coordinates.
    // Files are mirrored from public INEC CVR portal responses; no coordinates are generated.
    const inecStateFiles = {
        "1":"abia","2":"adamawa","3":"akwa-ibom","4":"anambra","5":"bauchi",
        "6":"bayelsa","7":"benue","8":"borno","9":"cross-river","10":"delta",
        "11":"ebonyi","12":"edo","13":"ekiti","14":"enugu","15":"fct",
        "16":"gombe","17":"imo","18":"jigawa","19":"kaduna","20":"kano",
        "21":"katsina","22":"kebbi","23":"kogi","24":"kwara","25":"lagos",
        "26":"nasarawa","27":"niger","28":"ogun","29":"ondo","30":"osun",
        "31":"oyo","32":"plateau","33":"rivers","34":"sokoto","35":"taraba",
        "36":"yobe","37":"zamfara"
    };
    const pollingUnitCache = new Map();

    app.get('/api/geo/polling-units-map', async (req, res) => {
        try {
            const requestedState = String(req.query.stateId || '').trim();
            const knownStates = geo.states();
            // Accept both the reference directory's state code and numeric INEC mirror ID.
            let stateId = requestedState.replace(/^0+(?=[0-9])/, '');
            let resolvedState = knownStates.find(item =>
                String(item.code || '').toLowerCase() === requestedState.toLowerCase()
            );
            if (!resolvedState) {
                resolvedState = knownStates.find(item =>
                    String(item.id || '').toLowerCase() === requestedState.toLowerCase()
                );
            }
            // The bundled geography package's state code is not guaranteed to
            // equal the numeric ID used by the public INEC CVR mirror. Resolve
            // by the selected state's canonical name first; only use a numeric
            // mirror ID when no canonical state record was matched.
            let slug = null;
            if (resolvedState) {
                const normalizedName = String(resolvedState.name || '')
                    .toLowerCase().replace(/[^a-z]/g, '');
                const match = Object.entries(inecStateFiles).find(([, fileSlug]) =>
                    fileSlug.replace(/[^a-z]/g, '') === normalizedName
                    || (fileSlug === 'fct' && /federalcapitalterritory|abuja/.test(normalizedName))
                );
                if (match) {
                    stateId = match[0];
                    slug = match[1];
                }
            }
            if (!slug) slug = inecStateFiles[stateId];
            if (!resolvedState && slug) {
                const normalizedSlug = slug.replace(/[^a-z]/g, '');
                resolvedState = knownStates.find(item => {
                    const normalizedName = String(item.name || '').toLowerCase().replace(/[^a-z]/g, '');
                    return normalizedName === normalizedSlug
                        || (normalizedSlug === 'fct' && /federalcapitalterritory|abuja/.test(normalizedName));
                });
            }
            if (!slug) {
                return res.status(400).json({ success: false, message: 'Select a valid INEC state.' });
            }

            const cached = pollingUnitCache.get(stateId);
            if (cached && Date.now() - cached.loadedAt < 6 * 60 * 60 * 1000) {
                return res.json(cached.data);
            }

            const base = 'https://raw.githubusercontent.com/kcemenike/find-my-polling-unit/main/inec_scraped/';
            const hierarchyUrl = base + `state_${stateId}_${slug}.json`;
            const coordinatesUrl = base + `state_${stateId}_${slug}_coords.json`;

            // The hierarchy is essential; the coordinate companion is optional.
            // A temporary failure to fetch coordinates must never hide the polling-unit list.
            async function fetchJsonWithRetry(url, attempts = 3) {
                let lastError;
                for (let attempt = 0; attempt < attempts; attempt++) {
                    try {
                        const response = await fetch(url, {
                            signal: AbortSignal.timeout(15000),
                            headers: { 'Accept': 'application/json' }
                        });
                        if (!response.ok) {
                            throw new Error(`Source returned HTTP ${response.status}`);
                        }
                        return await response.json();
                    } catch (error) {
                        lastError = error;
                        if (attempt < attempts - 1) {
                            await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)));
                        }
                    }
                }
                throw lastError || new Error('Source request failed.');
            }

            let hierarchy = null;
            let coordinates = {};
            let units = [];
            let stateName = '';

            // First try the public INEC CVR mirror for the richer hierarchy and locator points.
            try {
                hierarchy = await fetchJsonWithRetry(hierarchyUrl);
                stateName = hierarchy.name || '';
                try {
                    coordinates = await fetchJsonWithRetry(coordinatesUrl, 2);
                } catch (error) {
                    console.warn('INEC polling-unit coordinates unavailable; returning the full register without map pins:', error.message);
                }

                for (const lga of hierarchy.lgas || []) {
                    for (const ward of lga.wards || []) {
                        for (const pu of ward.pus || []) {
                            const point = coordinates[String(pu.id)] || {};
                            const lat = Number(point.lat);
                            const lng = Number(point.lng);
                            const valid = Number.isFinite(lat) && Number.isFinite(lng)
                                && lat >= 4 && lat <= 14 && lng >= 2 && lng <= 15;

                            units.push({
                                id: String(pu.id),
                                code: pu.code || '',
                                name: pu.name || '',
                                lga: lga.name || '',
                                lgaCode: lga.code || '',
                                ward: ward.name || '',
                                wardCode: ward.code || '',
                                latitude: valid ? lat : null,
                                longitude: valid ? lng : null,
                                coordinateSource: valid ? 'Public INEC CVR mirror (not independently verified)' : null,
                                coordinateStatus: valid ? 'published_unverified' : 'missing'
                            });
                        }
                    }
                }
            } catch (sourceError) {
                // Keep the member/admin polling-unit directory usable if GitHub or
                // the public mirror is unavailable. The bundled INEC geography
                // package supplies names and hierarchy, but not map coordinates.
                console.warn('INEC CVR mirror unavailable; using bundled polling-unit register:', sourceError.message);
                const state = resolvedState || knownStates.find(item =>
                    String(item.code || '') === String(stateId)
                );
                if (!state) throw sourceError;
                stateName = state.name;

                for (const lga of geo.lgas({ state: state.name })) {
                    for (const ward of geo.wards({ state: state.name, lga: lga.name })) {
                        for (const pu of geo.pollingUnits({
                            state: state.name,
                            lga: lga.name,
                            ward: ward.name
                        })) {
                            units.push({
                                id: String(pu.portal_id || pu.full_code || pu.code),
                                code: pu.code || '',
                                name: pu.name || '',
                                lga: lga.name || '',
                                lgaCode: lga.code || '',
                                ward: ward.name || '',
                                wardCode: ward.code || '',
                                latitude: null,
                                longitude: null,
                                coordinateSource: null
                            });
                        }
                    }
                }
            }

            // Database-approved coordinates take precedence over public mirror points.
            // Only administrator-approved records are labelled verified.
            if (pool) {
                try {
                    const approved = await pool.query(
                        `SELECT polling_unit_id, polling_unit_code, latitude, longitude, verified_by, verified_at
                         FROM public.verified_polling_unit_coordinates
                         WHERE state_id = $1`,
                        [String(stateId)]
                    );
                    const verifiedByCode = new Map(approved.rows.map(row => [String(row.polling_unit_code), row]));
                    for (const unit of units) {
                        const verified = verifiedByCode.get(String(unit.code));
                        if (!verified) continue;
                        const lat = Number(verified.latitude);
                        const lng = Number(verified.longitude);
                        if (!Number.isFinite(lat) || lat < 4 || lat > 14 ||
                            !Number.isFinite(lng) || lng < 2 || lng > 15) continue;
                        unit.latitude = lat;
                        unit.longitude = lng;
                        unit.coordinateSource = 'Naija Poll Watch administrator-reviewed submission';
                        unit.coordinateStatus = 'verified';
                        unit.coordinateVerifiedAt = verified.verified_at;
                    }
                } catch (error) {
                    console.error('Approved polling-unit coordinate lookup failed:', error.message);
                }
            }

            const data = {
                success: true,
                source: hierarchy
                    ? 'Publicly mirrored INEC CVR register; published coordinates are not independently verified'
                    : 'Bundled nigeria-inec-geo polling-unit register fallback; coordinates unavailable',
                state: stateName,
                stateId,
                total: units.length,
                mapped: units.filter(unit => unit.latitude !== null).length,
                verified: units.filter(unit => unit.coordinateStatus === 'verified').length,
                publishedUnverified: units.filter(unit => unit.coordinateStatus === 'published_unverified').length,
                unmapped: units.filter(unit => unit.latitude === null).length,
                pollingUnits: units
            };

            pollingUnitCache.set(stateId, { loadedAt: Date.now(), data });
            res.set('Cache-Control', 'public, max-age=300');
            return res.json(data);
        } catch (error) {
            console.error('INEC polling-unit map lookup failed:', error.message);
            return res.status(502).json({
                success: false,
                message: 'Could not load the INEC polling-unit register. Please try again.'
            });
        }
    });

    // Validate the complete INEC hierarchy before account creation.
    app.post('/api/geo/validate', (req, res) => {
        try {
            const { stateCode, lgaCode, wardCode, pollingUnitCode } =
                req.body || {};

            if (!stateCode || !lgaCode || !wardCode || !pollingUnitCode) {
                return res.status(400).json({
                    success: false,
                    message: 'State, LGA, Ward and Polling Unit are all required.'
                });
            }

            const state = geo.states().find(item => item.code === stateCode);

            if (!state) {
                return res.status(400).json({
                    success: false,
                    message: 'The selected state is invalid.'
                });
            }

            const lga = geo.lgas({ state: state.name })
                .find(item => item.code === lgaCode);

            if (!lga) {
                return res.status(400).json({
                    success: false,
                    message: 'The selected LGA does not belong to this state.'
                });
            }

            const ward = geo.wards({
                state: state.name,
                lga: lga.name
            }).find(item => item.code === wardCode);

            if (!ward) {
                return res.status(400).json({
                    success: false,
                    message: 'The selected Ward does not belong to this LGA.'
                });
            }

            const pollingUnit = geo.pollingUnits({
                state: state.name,
                lga: lga.name,
                ward: ward.name
            }).find(item => item.code === pollingUnitCode);

            if (!pollingUnit) {
                return res.status(400).json({
                    success: false,
                    message: 'The selected Polling Unit does not belong to this Ward.'
                });
            }

            return res.json({
                success: true,
                message: 'Electoral location verified.',
                location: {
                    state: state.name,
                    lga: lga.name,
                    ward: ward.name,
                    pollingUnit: pollingUnit.name
                }
            });
        } catch (error) {
            console.error('Location validation failed:', error.message);
            return res.status(500).json({
                success: false,
                message: 'Unable to verify your electoral location. Please try again.'
            });
        }
    });

    console.log('INEC GEOGRAPHY ROUTES: READY');
    return { invalidatePollingUnitCache: stateId => pollingUnitCache.delete(String(stateId)) };
}

module.exports = { registerGeoRoutes };
