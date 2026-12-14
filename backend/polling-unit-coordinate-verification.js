'use strict';

const express = require('express');
const geo = require('nigeria-inec-geo');

function createPollingUnitCoordinateRouter({ pool, authenticate, requireAdmin, getUserId, invalidatePollingUnitCache }) {
  if (!pool || !authenticate || !requireAdmin || !getUserId) {
    throw new Error('Polling-unit coordinate router requires pool, authentication, admin authorization and user ID.');
  }

  const normalize = value => String(value || '').toLowerCase().trim().replace(/\s+state$/i, '').replace(/[^a-z0-9]/g, '');
  const stateFiles = {
    '1':'abia','2':'adamawa','3':'akwa-ibom','4':'anambra','5':'bauchi','6':'bayelsa',
    '7':'benue','8':'borno','9':'cross-river','10':'delta','11':'ebonyi','12':'edo',
    '13':'ekiti','14':'enugu','15':'fct','16':'gombe','17':'imo','18':'jigawa',
    '19':'kaduna','20':'kano','21':'katsina','22':'kebbi','23':'kogi','24':'kwara',
    '25':'lagos','26':'nasarawa','27':'niger','28':'ogun','29':'ondo','30':'osun',
    '31':'oyo','32':'plateau','33':'rivers','34':'sokoto','35':'taraba','36':'yobe','37':'zamfara'
  };
  function validateCanonicalLocation(body) {
    const slug = stateFiles[String(body.stateId).replace(/^0+(?=[0-9])/, '')];
    if (!slug) return null;
    const state = geo.states().find(item => normalize(item.name) === normalize(slug)
      || (slug === 'fct' && /federalcapitalterritory|abuja/.test(normalize(item.name))));
    if (!state || normalize(state.name) !== normalize(body.stateName)) return null;
    const lga = geo.lgas({ state: state.name }).find(item => normalize(item.name) === normalize(body.lgaName));
    if (!lga) return null;
    const ward = geo.wards({ state: state.name, lga: lga.name })
      .find(item => normalize(item.name) === normalize(body.wardName));
    if (!ward) return null;
    const unit = geo.pollingUnits({ state: state.name, lga: lga.name, ward: ward.name })
      .find(item => String(item.code) === String(body.pollingUnitCode));
    if (!unit || normalize(unit.name) !== normalize(body.pollingUnitName)) return null;
    return { state, lga, ward, unit };
  }

  const router = express.Router();
  router.use(authenticate);

  // Any authenticated member may submit a proposed correction. It remains pending.
  router.post('/submissions', async (req, res) => {
    const b = req.body || {};
    const required = ['pollingUnitId','pollingUnitCode','pollingUnitName','stateId','stateName','lgaName','wardName','sourceDescription'];
    for (const key of required) {
      if (typeof b[key] !== 'string' || !b[key].trim()) {
        return res.status(400).json({ success: false, message: key + ' is required.' });
      }
    }
    const latitude = Number(b.latitude);
    const longitude = Number(b.longitude);
    if (!Number.isFinite(latitude) || latitude < 4 || latitude > 14 ||
        !Number.isFinite(longitude) || longitude < 2 || longitude > 15) {
      return res.status(400).json({ success: false, message: 'Coordinates must be valid and within Nigeria.' });
    }
    const evidenceUrl = typeof b.evidenceUrl === 'string' ? b.evidenceUrl.trim().slice(0, 1000) : null;
    if (evidenceUrl && !/^https:\/\//i.test(evidenceUrl)) {
      return res.status(400).json({ success: false, message: 'Evidence link must use HTTPS.' });
    }
    const canonical = validateCanonicalLocation(b);
    if (!canonical) {
      return res.status(400).json({ success: false, message: 'The selected state, LGA, ward and polling unit do not match the server electoral register. Please select the polling unit again.' });
    }
    const accuracy = b.accuracyMeters == null ? null : Number(b.accuracyMeters);
    if (accuracy !== null && (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100000)) {
      return res.status(400).json({ success: false, message: 'GPS accuracy must be a valid value in metres.' });
    }
    const sourceDescription = b.sourceDescription.trim().slice(0, 2000);
    if (sourceDescription.length < 10) {
      return res.status(400).json({ success: false, message: 'Explain how the coordinates were collected (at least 10 characters).' });
    }
    try {
      const saved = await pool.query(
        `INSERT INTO public.polling_unit_coordinate_submissions
          (polling_unit_id,polling_unit_code,polling_unit_name,state_id,state_name,lga_name,ward_name,
           latitude,longitude,accuracy_m,evidence_url,source_description,submitted_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         RETURNING id,polling_unit_id,polling_unit_code,polling_unit_name,state_id,state_name,
                   lga_name,ward_name,latitude,longitude,accuracy_m,evidence_url,source_description,status,created_at`,
        [String(canonical.unit.id || canonical.unit.code).slice(0,120),String(canonical.unit.code).slice(0,120),
         String(canonical.unit.name).slice(0,300),String(b.stateId).slice(0,20),
         canonical.state.name,canonical.lga.name,canonical.ward.name,
         latitude,longitude,accuracy,evidenceUrl || null,sourceDescription,String(getUserId(req))]
      );
      return res.status(201).json({ success: true, message: 'Coordinate submission received and queued for admin review. It is not yet verified.', submission: saved.rows[0] });
    } catch (error) {
      console.error('Polling-unit coordinate submission:', error.message);
      return res.status(500).json({ success: false, message: 'Could not save coordinate submission.' });
    }
  });

  router.get('/my-submissions', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT id,polling_unit_id,polling_unit_code,polling_unit_name,state_name,lga_name,ward_name,
                latitude,longitude,evidence_url,source_description,status,review_notes,created_at,reviewed_at
         FROM public.polling_unit_coordinate_submissions
         WHERE submitted_by=$1 ORDER BY created_at DESC LIMIT 100`,
        [String(getUserId(req))]
      );
      return res.json({ success: true, submissions: result.rows });
    } catch (error) {
      console.error('Member coordinate submissions:', error.message);
      return res.status(500).json({ success: false, message: 'Could not load your coordinate submissions.' });
    }
  });

  // Review routes are mounted under /api/admin and require an admin role.
  const admin = express.Router();
  admin.use(authenticate);
  admin.use(requireAdmin);

  admin.get('/geographic/coordinate-submissions', async (req, res) => {
    const status = ['pending','approved','rejected'].includes(req.query.status) ? req.query.status : 'pending';
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    try {
      const result = await pool.query(
        `SELECT id,polling_unit_id,polling_unit_code,polling_unit_name,state_id,state_name,lga_name,ward_name,
                latitude,longitude,evidence_url,source_description,status,submitted_by,reviewed_by,
                reviewed_at,review_notes,created_at
         FROM public.polling_unit_coordinate_submissions
         WHERE status=$1 ORDER BY created_at ASC LIMIT $2`,
        [status,limit]
      );
      return res.json({ success: true, submissions: result.rows });
    } catch (error) {
      console.error('Admin coordinate review queue:', error.message);
      return res.status(500).json({ success: false, message: 'Could not load coordinate review queue.' });
    }
  });

  admin.patch('/geographic/coordinate-submissions/:id', async (req, res) => {
    const decision = String(req.body?.status || '');
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0,2000) : '';
    if (!['approved','rejected'].includes(decision)) {
      return res.status(400).json({ success: false, message: 'Decision must be approved or rejected.' });
    }
    if (notes.length < 5) {
      return res.status(400).json({ success: false, message: 'A review note of at least five characters is required.' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const current = await client.query(
        'SELECT id,status FROM public.polling_unit_coordinate_submissions WHERE id=$1 FOR UPDATE',
        [req.params.id]
      );
      if (!current.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Coordinate submission not found.' });
      }
      if (current.rows[0].status !== 'pending') {
        await client.query('ROLLBACK');
        return res.status(409).json({ success: false, message: 'Only pending submissions can be reviewed.' });
      }
      const updated = await client.query(
        `UPDATE public.polling_unit_coordinate_submissions
         SET status=$2,review_notes=$3,reviewed_by=$4,reviewed_at=NOW(),updated_at=NOW()
         WHERE id=$1
         RETURNING id,polling_unit_id,polling_unit_code,polling_unit_name,state_id,state_name,lga_name,ward_name,
                   latitude,longitude,status,review_notes,reviewed_by,reviewed_at`,
        [req.params.id,decision,notes,String(getUserId(req))]
      );
      if (decision === 'approved') {
        const submission = updated.rows[0];
        const full = await client.query(
          'SELECT * FROM public.polling_unit_coordinate_submissions WHERE id=$1',
          [req.params.id]
        );
        const item = full.rows[0];
        await client.query(
          `INSERT INTO public.verified_polling_unit_coordinates
            (state_id,polling_unit_id,polling_unit_code,polling_unit_name,state_name,lga_name,ward_name,
             latitude,longitude,source_submission_id,verified_by,verified_at,updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW(),NOW())
           ON CONFLICT (state_id,polling_unit_id) DO UPDATE SET
             polling_unit_code=EXCLUDED.polling_unit_code,polling_unit_name=EXCLUDED.polling_unit_name,
             state_name=EXCLUDED.state_name,lga_name=EXCLUDED.lga_name,ward_name=EXCLUDED.ward_name,
             latitude=EXCLUDED.latitude,longitude=EXCLUDED.longitude,
             source_submission_id=EXCLUDED.source_submission_id,verified_by=EXCLUDED.verified_by,
             verified_at=NOW(),updated_at=NOW()`,
          [item.state_id,item.polling_unit_id,item.polling_unit_code,item.polling_unit_name,
           item.state_name,item.lga_name,item.ward_name,item.latitude,item.longitude,
           item.id,String(getUserId(req))]
        );
      }
      await client.query(
        `INSERT INTO public.admin_audit_log (admin_id,action,target_type,target_id,details,ip_address)
         VALUES ($1,$2,'polling_unit_coordinate_submission',$3,$4::jsonb,$5)`,
        [String(getUserId(req)),'polling_unit_coordinate.'+decision,String(req.params.id),
         JSON.stringify({previous_status:'pending',status:decision,notes}),req.ip || null]
      );
      await client.query('COMMIT');
      if (decision === 'approved' && typeof invalidatePollingUnitCache === 'function') {
        invalidatePollingUnitCache(updated.rows[0].state_id);
      }
      return res.json({ success: true, message: 'Coordinate submission ' + decision + '.', submission: updated.rows[0] });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Admin coordinate review decision:', error.message);
      return res.status(500).json({ success: false, message: 'Could not save coordinate review decision.' });
    } finally {
      client.release();
    }
  });

  return { memberRouter: router, adminRouter: admin };
}

module.exports = createPollingUnitCoordinateRouter;
