const express = require('express');
const crypto = require('crypto');

function createElectionReportsRouter(pool, authenticate, getUserId) {
  if (!pool || !authenticate || !getUserId) {
    throw new Error('Election reports require authentication and database');
  }

  const router = express.Router();
  router.use(authenticate);

  const categories = [
    'vote_buying',
    'intimidation',
    'violence',
    'ballot_box_snatching',
    'result_manipulation',
    'late_arrival',
    'missing_materials',
    'disenfranchisement',
    'other'
  ];

  router.post('/', async (req, res) => {
    const userId = getUserId(req);
    const data = req.body || {};

    const required = [
      'electionType',
      'state',
      'lga',
      'incidentCategory',
      'incidentDescription'
    ];

    for (const field of required) {
      if (typeof data[field] !== 'string' || !data[field].trim()) {
        return res.status(400).json({
          error: `${field} is required`
        });
      }
    }

    if (!categories.includes(data.incidentCategory)) {
      return res.status(400).json({
        error: 'Invalid incident category'
      });
    }

    if (data.incidentDescription.trim().length > 10000) {
      return res.status(400).json({
        error: 'Incident description is too long'
      });
    }

    const latitude = data.latitude == null ? null : Number(data.latitude);
    const longitude = data.longitude == null ? null : Number(data.longitude);

    if (
      (latitude === null) !== (longitude === null) ||
      (latitude !== null &&
        (!Number.isFinite(latitude) || latitude < -90 || latitude > 90)) ||
      (longitude !== null &&
        (!Number.isFinite(longitude) || longitude < -180 || longitude > 180))
    ) {
      return res.status(400).json({
        error: 'Invalid GPS coordinates'
      });
    }

    const evidence = Array.isArray(data.evidence) ? data.evidence : [];

    if (evidence.length > 10) {
      return res.status(400).json({
        error: 'Maximum 10 evidence references allowed'
      });
    }

    // Evidence must refer to files uploaded through a trusted
    // upload service, not arbitrary URLs supplied by the browser.
    if (evidence.some(item =>
      !item || typeof item.fileId !== 'string' ||
      item.fileId.length > 200
    )) {
      return res.status(400).json({
        error: 'Invalid evidence reference'
      });
    }

    const reference =
      'NPW-' + crypto.randomBytes(6).toString('hex').toUpperCase();

    try {
      const result = await pool.query(
        `INSERT INTO election_reports (
          report_reference, user_id, election_type,
          election_date, state, lga, ward, polling_unit,
          incident_category, incident_description,
          incident_time, latitude, longitude, evidence
        )
        VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14
        )
        RETURNING id, report_reference, status, created_at`,
        [
          reference,
          userId,
          data.electionType.trim(),
          data.electionDate || null,
          data.state.trim(),
          data.lga.trim(),
          data.ward || null,
          data.pollingUnit || null,
          data.incidentCategory,
          data.incidentDescription.trim(),
          data.incidentTime || null,
          latitude,
          longitude,
          JSON.stringify(evidence)
        ]
      );

      res.status(201).json({
        success: true,
        report: result.rows[0]
      });
    } catch (error) {
      console.error('Election report submission:', error);
      res.status(500).json({
        error: 'Could not submit election report'
      });
    }
  });

  router.get('/mine', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id, report_reference, election_type,
          election_date, state, lga, ward, polling_unit,
          incident_category, incident_description,
          latitude, longitude, status, created_at, updated_at
         FROM election_reports
         WHERE user_id = $1
         ORDER BY created_at DESC`,
        [getUserId(req)]
      );

      res.json({ reports: result.rows });
    } catch (error) {
      console.error('Election report history:', error);
      res.status(500).json({
        error: 'Could not load your reports'
      });
    }
  });

  router.get('/:reference', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT report_reference, election_type,
          election_date, state, lga, ward, polling_unit,
          incident_category, incident_description,
          latitude, longitude, evidence, status,
          created_at, updated_at
         FROM election_reports
         WHERE report_reference = $1 AND user_id = $2`,
        [req.params.reference, getUserId(req)]
      );

      if (!result.rowCount) {
        return res.status(404).json({ error: 'Report not found' });
      }

      res.json({ report: result.rows[0] });
    } catch (error) {
      console.error('Election report lookup:', error);
      res.status(500).json({
        error: 'Could not retrieve report'
      });
    }
  });

  return router;
}

module.exports = createElectionReportsRouter;
