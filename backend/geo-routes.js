const geo = require('nigeria-inec-geo');

function registerGeoRoutes(app) {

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
}

module.exports = { registerGeoRoutes };
