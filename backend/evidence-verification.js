'use strict';

const express = require('express');

const INCIDENT_STATUSES = ['submitted','under_review','verified','rejected','resolved'];
const OBSERVATION_STATUSES = ['submitted','under_review','verified','rejected'];

function registerEvidenceVerificationRoutes(app, { pool, authenticate, requireAdmin, getUserId }) {
  const router = express.Router();
  router.use(authenticate, async (req, res, next) => {
    try {
      const role = await pool.query(
        'SELECT role FROM public.admin_roles WHERE user_id = $1 LIMIT 1',
        [String(getUserId(req))]
      );
      if (!role.rowCount || role.rows[0].role !== 'super_admin') {
        return res.status(403).json({ success:false, message:'Founder access required.' });
      }
      next();
    } catch (error) {
      console.error('Evidence verification authorization:', error.message);
      res.status(500).json({success:false,message:'Unable to verify founder access.'});
    }
  });

  const ready = pool.query(`
    CREATE TABLE IF NOT EXISTS public.evidence_verification_audit (
      id BIGSERIAL PRIMARY KEY,
      source_type VARCHAR(20) NOT NULL CHECK (source_type IN ('incident','observation')),
      report_reference VARCHAR(60) NOT NULL,
      reviewer_user_id TEXT NOT NULL,
      action VARCHAR(30) NOT NULL,
      previous_status VARCHAR(30),
      new_status VARCHAR(30) NOT NULL,
      review_note VARCHAR(2000),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `).then(() => pool.query(`
    CREATE INDEX IF NOT EXISTS idx_evidence_verification_audit_report
    ON public.evidence_verification_audit(source_type, report_reference, created_at DESC)
  `));

  router.get('/queue', async (req, res) => {
    try {
      await ready;
      const status = String(req.query.status || 'all');
      const source = String(req.query.source || 'all');
      const stateCode = String(req.query.stateCode || '').trim().slice(0, 50);
      const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 50, 1), 100);
      const offset = Math.max(Number.parseInt(req.query.offset, 10) || 0, 0);
      if (!['all','submitted','under_review','verified','rejected','resolved'].includes(status)) {
        return res.status(400).json({ success:false, message:'Invalid status filter.' });
      }
      if (!['all','incident','observation'].includes(source)) {
        return res.status(400).json({ success:false, message:'Invalid source filter.' });
      }

      const result = await pool.query(`
        WITH reports AS (
          SELECT
            'incident'::text AS source_type,
            i.incident_reference AS report_reference,
            i.reporter_user_id AS reporter_user_id,
            i.incident_type AS report_type,
            i.title, i.description, i.state_code, i.lga_code, i.ward_code,
            i.polling_unit_code, i.latitude, i.longitude,
            i.occurred_at AS report_time, i.severity, i.status,
            i.evidence, i.created_at,
            (SELECT COUNT(*)::int FROM public.election_incidents d
             WHERE d.id <> i.id
               AND d.reporter_user_id = i.reporter_user_id
               AND d.incident_type = i.incident_type
               AND COALESCE(d.polling_unit_code,'') = COALESCE(i.polling_unit_code,'')
               AND d.created_at BETWEEN i.created_at - INTERVAL '24 hours'
                                    AND i.created_at + INTERVAL '24 hours') AS duplicate_count
          FROM public.election_incidents i
          UNION ALL
          SELECT
            'observation'::text,
            o.observation_reference,
            o.observer_user_id,
            o.observation_type,
            o.title, o.description, o.state_code, o.lga_code, o.ward_code,
            o.polling_unit_code, o.latitude, o.longitude,
            o.observed_at, o.severity, o.status,
            o.evidence, o.created_at,
            (SELECT COUNT(*)::int FROM public.polling_unit_observations d
             WHERE d.id <> o.id
               AND d.observer_user_id = o.observer_user_id
               AND d.observation_type = o.observation_type
               AND d.polling_unit_code = o.polling_unit_code
               AND d.created_at BETWEEN o.created_at - INTERVAL '24 hours'
                                    AND o.created_at + INTERVAL '24 hours')
          FROM public.polling_unit_observations o
        )
        SELECT r.*,
          (r.latitude IS NULL OR r.longitude IS NULL) AS gps_missing,
          COALESCE(jsonb_array_length(
            CASE WHEN jsonb_typeof(r.evidence) = 'array' THEN r.evidence ELSE '[]'::jsonb END
          ),0)::int AS evidence_count,
          (SELECT COUNT(*)::int FROM public.evidence_verification_audit a
           WHERE a.source_type = r.source_type AND a.report_reference = r.report_reference) AS review_actions
        FROM reports r
        WHERE ($1 = 'all' OR r.status = $1)
          AND ($2 = 'all' OR r.source_type = $2)
          AND ($3 = '' OR r.state_code = $3)
        ORDER BY CASE WHEN r.status IN ('submitted','under_review') THEN 0 ELSE 1 END,
                 r.created_at DESC
        LIMIT $4 OFFSET $5
      `, [status, source, stateCode, limit, offset]);

      res.json({ success:true, reports:result.rows, pagination:{limit,offset} });
    } catch (error) {
      console.error('Evidence verification queue:', error.message);
      res.status(500).json({ success:false, message:'Unable to load evidence verification queue.' });
    }
  });

  router.get('/:source/:reference/history', async (req, res) => {
    try {
      await ready;
      const source = req.params.source;
      if (!['incident','observation'].includes(source)) {
        return res.status(400).json({success:false,message:'Invalid report source.'});
      }
      const result = await pool.query(`
        SELECT action, previous_status, new_status, review_note, reviewer_user_id, created_at
        FROM public.evidence_verification_audit
        WHERE source_type = $1 AND report_reference = $2
        ORDER BY created_at DESC LIMIT 100
      `, [source, req.params.reference]);
      res.json({success:true,history:result.rows});
    } catch (error) {
      console.error('Evidence review history:', error.message);
      res.status(500).json({success:false,message:'Unable to load review history.'});
    }
  });

  router.patch('/:source/:reference/review', async (req, res) => {
    const source = req.params.source;
    const statuses = source === 'incident' ? INCIDENT_STATUSES :
      source === 'observation' ? OBSERVATION_STATUSES : null;
    const status = typeof req.body?.status === 'string' ? req.body.status : '';
    const note = typeof req.body?.reviewNote === 'string' ? req.body.reviewNote.trim() : '';
    if (!statuses) return res.status(400).json({success:false,message:'Invalid report source.'});
    if (!statuses.includes(status)) return res.status(400).json({success:false,message:'Invalid review decision.'});
    if (note.length > 2000) return res.status(400).json({success:false,message:'Review note must be 2,000 characters or fewer.'});

    const client = await pool.connect();
    try {
      await ready;
      await client.query('BEGIN');
      let current;
      if (source === 'incident') {
        current = await client.query(
          'SELECT id, status FROM public.election_incidents WHERE incident_reference = $1 FOR UPDATE',
          [req.params.reference]
        );
      } else {
        current = await client.query(
          'SELECT id, status FROM public.polling_unit_observations WHERE observation_reference = $1 FOR UPDATE',
          [req.params.reference]
        );
      }
      if (!current.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({success:false,message:'Report not found.'});
      }
      const previousStatus = current.rows[0].status;
      if (source === 'incident') {
        await client.query(`
          UPDATE public.election_incidents
          SET status=$1, verified_by=$2,
              verified_at=CASE WHEN $1='verified' THEN NOW() ELSE verified_at END,
              resolution_notes=$3, updated_at=NOW()
          WHERE incident_reference=$4
        `, [status, String(getUserId(req)), note || null, req.params.reference]);
        await client.query(`
          INSERT INTO public.election_incident_updates
            (incident_id, updated_by, previous_status, new_status, update_message)
          VALUES ($1,$2,$3,$4,$5)
        `, [current.rows[0].id, String(getUserId(req)), previousStatus, status, note || ('Evidence review status changed to ' + status + '.')]);
      } else {
        await client.query(`
          UPDATE public.polling_unit_observations
          SET status=$1, reviewed_by=$2, reviewed_at=NOW(),
              review_notes=$3, updated_at=NOW()
          WHERE observation_reference=$4
        `, [status, String(getUserId(req)), note || null, req.params.reference]);
      }
      await client.query(`
        INSERT INTO public.evidence_verification_audit
          (source_type, report_reference, reviewer_user_id, action, previous_status, new_status, review_note)
        VALUES ($1,$2,$3,'review_decision',$4,$5,$6)
      `, [source, req.params.reference, String(getUserId(req)), previousStatus, status, note || null]);
      await client.query('COMMIT');
      res.json({success:true,message:'Evidence review decision saved.',review:{source,reference:req.params.reference,previousStatus,status,reviewNote:note || null}});
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Evidence review decision:', error.message);
      res.status(500).json({success:false,message:'Unable to save evidence review decision.'});
    } finally {
      client.release();
    }
  });

  app.use('/api/admin/evidence-verification', router);
  console.log('Evidence verification routes registered.');
}

module.exports = registerEvidenceVerificationRoutes;
