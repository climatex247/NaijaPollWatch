const express = require('express');
const crypto = require('node:crypto');
const multer = require('multer');
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

function registerObserverVerificationRoutes(app, { pool, authenticate, getUserId }) {
  const member = express.Router();
  const founder = express.Router();
  const publicVerification = express.Router();
  const privateBucket = 'npw-education-media';
  const s3 = new S3Client({ forcePathStyle: true });
  const identityUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 8 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => {
      if (!['image/jpeg','image/png','image/webp','application/pdf'].includes(file.mimetype)) return cb(new Error('Upload a JPG, PNG, WebP image or PDF document.'));
      cb(null, true);
    }
  });
  function validIdentityFile(file) {
    const b = file.buffer;
    if (file.mimetype === 'image/jpeg') return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    if (file.mimetype === 'image/png') return b.length > 8 && b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    if (file.mimetype === 'image/webp') return b.length > 12 && b.toString('ascii',0,4) === 'RIFF' && b.toString('ascii',8,12) === 'WEBP';
    if (file.mimetype === 'application/pdf') return b.length > 5 && b.toString('ascii',0,5) === '%PDF-';
    return false;
  }

  member.use(authenticate);
  founder.use(authenticate, async (req, res, next) => {
    try {
      const role = await pool.query(
        'SELECT role FROM admin_roles WHERE user_id = $1 LIMIT 1',
        [String(getUserId(req))]
      );
      if (!role.rowCount || role.rows[0].role !== 'super_admin') {
        return res.status(403).json({ success: false, message: 'Founder access required.' });
      }
      next();
    } catch (error) {
      console.error('Observer founder authorization:', error.message);
      res.status(500).json({ success: false, message: 'Unable to verify founder access.' });
    }
  });

  const ready = pool.query(`
    CREATE TABLE IF NOT EXISTS public.observer_applications (
      id BIGSERIAL PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE,
      application_note VARCHAR(2000),
      status VARCHAR(24) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','under_review','needs_information','approved','rejected','suspended')),
      observer_id VARCHAR(48) UNIQUE,
      reviewed_by TEXT,
      review_note VARCHAR(2000),
      submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      reviewed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `).then(() => pool.query(`
    CREATE INDEX IF NOT EXISTS idx_observer_applications_status
    ON public.observer_applications(status, submitted_at DESC)
  `)).then(() => pool.query(`
    CREATE TABLE IF NOT EXISTS public.observer_application_events (
      id BIGSERIAL PRIMARY KEY,
      application_id BIGINT NOT NULL REFERENCES public.observer_applications(id) ON DELETE CASCADE,
      actor_user_id TEXT NOT NULL,
      action VARCHAR(40) NOT NULL,
      previous_status VARCHAR(24),
      new_status VARCHAR(24),
      note VARCHAR(2000),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)).then(() => pool.query(`
    CREATE INDEX IF NOT EXISTS idx_observer_application_events_history
    ON public.observer_application_events(application_id, created_at DESC, id DESC)
  `)).then(() => pool.query(`
    CREATE TABLE IF NOT EXISTS public.observer_application_documents (
      id BIGSERIAL PRIMARY KEY,
      application_id BIGINT NOT NULL UNIQUE REFERENCES public.observer_applications(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      object_key TEXT NOT NULL UNIQUE,
      mime_type VARCHAR(100) NOT NULL,
      original_name VARCHAR(255) NOT NULL,
      file_size INTEGER NOT NULL,
      uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `));

  // Authenticated self-check: reveals only the signed-in account's own admin role.
  // This lets the founder confirm access without exposing another member's account ID.
  member.get('/founder-access', async (req, res) => {
    try {
      const userId = String(getUserId(req));
      const result = await pool.query(
        'SELECT role FROM public.admin_roles WHERE user_id = $1 LIMIT 1',
        [userId]
      );
      const role = result.rows[0]?.role || null;
      res.json({
        success: true,
        founderAccess: role === 'super_admin',
        role: role || 'member'
      });
    } catch (error) {
      console.error('Founder access self-check:', error.message);
      res.status(500).json({
        success: false,
        message: 'Unable to check this account’s access.'
      });
    }
  });

  member.get('/applications/me/history', async (req, res) => {
    try {
      await ready;
      const userId = String(getUserId(req));
      const application = await pool.query(
        'SELECT id FROM public.observer_applications WHERE user_id = $1 LIMIT 1',
        [userId]
      );
      if (!application.rowCount) {
        return res.json({ success: true, events: [] });
      }
      const result = await pool.query(`
        SELECT action, previous_status, new_status, note, created_at
        FROM public.observer_application_events
        WHERE application_id = $1
        ORDER BY created_at DESC, id DESC
        LIMIT 50
      `, [application.rows[0].id]);
      res.json({ success: true, events: result.rows });
    } catch (error) {
      console.error('Member observer application history:', error.message);
      res.status(500).json({ success: false, message: 'Unable to load your application history.' });
    }
  });

  member.post('/applications/me/document', identityUpload.single('identityDocument'), async (req, res) => {
    let objectKey = null;
    try {
      await ready;
      if (!req.file) return res.status(400).json({ success: false, message: 'Choose an identity document to upload.' });
      if (!validIdentityFile(req.file)) return res.status(400).json({ success: false, message: 'The file content does not match its declared document type.' });
      const userId = String(getUserId(req));
      const application = await pool.query("SELECT id, status FROM public.observer_applications WHERE user_id = $1 LIMIT 1", [userId]);
      if (!application.rowCount) return res.status(409).json({ success: false, message: 'Submit your observer application before uploading a document.' });
      if (!['pending','under_review','needs_information'].includes(application.rows[0].status)) return res.status(409).json({ success: false, message: 'Documents can only be uploaded while your application is under review or awaiting information.' });
      const extension = req.file.mimetype === 'image/jpeg' ? '.jpg' : req.file.mimetype === 'image/png' ? '.png' : req.file.mimetype === 'image/webp' ? '.webp' : '.pdf';
      objectKey = 'observer-private/' + crypto.randomUUID() + extension;
      await s3.send(new PutObjectCommand({ Bucket: privateBucket, Key: objectKey, Body: req.file.buffer, ContentType: req.file.mimetype, ServerSideEncryption: 'AES256' }));
      const saved = await pool.query(`
        INSERT INTO public.observer_application_documents (application_id,user_id,object_key,mime_type,original_name,file_size)
        VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (application_id) DO UPDATE SET
          user_id=EXCLUDED.user_id, object_key=EXCLUDED.object_key,
          mime_type=EXCLUDED.mime_type, original_name=EXCLUDED.original_name,
          file_size=EXCLUDED.file_size, uploaded_at=NOW()
        RETURNING id,mime_type,original_name,file_size,uploaded_at
      `, [application.rows[0].id,userId,objectKey,req.file.mimetype,req.file.originalname.slice(0,255),req.file.size]);
      res.status(201).json({ success: true, document: saved.rows[0], message: 'Identity document uploaded securely.' });
    } catch (error) {
      if (objectKey) await s3.send(new DeleteObjectCommand({ Bucket: privateBucket, Key: objectKey })).catch(() => {});
      console.error('Observer identity document upload:', error.message);
      res.status(500).json({ success: false, message: 'Unable to upload your identity document.' });
    }
  });

  member.post('/applications', async (req, res) => {
    try {
      await ready;
      const userId = String(getUserId(req));
      const note = typeof req.body?.applicationNote === 'string' ? req.body.applicationNote.trim() : '';
      if (note.length > 2000) return res.status(400).json({ success: false, message: 'Application note is too long.' });

      const profile = await pool.query(
        'SELECT user_id FROM public.member_profiles WHERE user_id = $1 LIMIT 1',
        [userId]
      );
      if (!profile.rowCount) return res.status(400).json({ success: false, message: 'Complete your membership profile before applying.' });

      const account = await pool.query(
        'SELECT "emailVerified" FROM neon_auth."user" WHERE id::text = $1 LIMIT 1',
        [userId]
      );
      if (!account.rowCount || account.rows[0].emailVerified !== true) {
        return res.status(403).json({ success: false, message: 'Verify your email before applying.' });
      }

      const existing = await pool.query(
        'SELECT status FROM public.observer_applications WHERE user_id = $1',
        [userId]
      );
      if (existing.rowCount && ['pending','under_review','needs_information','approved'].includes(existing.rows[0].status)) {
        return res.status(409).json({ success: false, message: 'An observer application already exists.', status: existing.rows[0].status });
      }

      const result = await pool.query(`
        INSERT INTO public.observer_applications (user_id, application_note, status, observer_id, reviewed_by, review_note, reviewed_at, submitted_at, updated_at)
        VALUES ($1,$2,'pending',NULL,NULL,NULL,NULL,NOW(),NOW())
        ON CONFLICT (user_id) DO UPDATE SET
          application_note = EXCLUDED.application_note,
          status = 'pending',
          observer_id = NULL,
          reviewed_by = NULL,
          review_note = NULL,
          reviewed_at = NULL,
          submitted_at = NOW(),
          updated_at = NOW()
        RETURNING id, status, submitted_at
      `, [userId, note || null]);
      await pool.query(`
        INSERT INTO public.observer_application_events
          (application_id, actor_user_id, action, previous_status, new_status, note)
        VALUES ($1, $2, 'application_submitted', NULL, 'pending', $3)
      `, [result.rows[0].id, userId, note || null]);
      res.status(201).json({ success: true, message: 'Observer application submitted for founder review.', application: result.rows[0] });
    } catch (error) {
      console.error('Submit observer application:', error.message);
      res.status(500).json({ success: false, message: 'Unable to submit observer application.' });
    }
  });

  // Public credential lookup: only approved, active credentials are disclosed.
  publicVerification.get('/credentials/:observerId', async (req, res) => {
    try {
      await ready;
      const observerId = String(req.params.observerId || '').trim().toUpperCase();
      if (!/^NPW-OBS-\d{4}-[A-F0-9]{10}$/.test(observerId)) {
        return res.status(400).json({ success: false, message: 'Enter a valid observer credential number.' });
      }
      const result = await pool.query(`
        SELECT a.observer_id, a.reviewed_at AS issued_at,
               p.full_name, p.state
        FROM public.observer_applications a
        JOIN public.member_profiles p ON p.user_id = a.user_id
        WHERE a.observer_id = $1 AND a.status = 'approved'
        LIMIT 1
      `, [observerId]);
      if (!result.rowCount) {
        return res.status(404).json({
          success: true,
          verified: false,
          message: 'No active observer credential was found. It may be invalid, rejected or suspended.'
        });
      }
      res.json({
        success: true,
        verified: true,
        credential: result.rows[0],
        message: 'This observer credential is active in the Naija Poll Watch register.'
      });
    } catch (error) {
      console.error('Public observer credential verification:', error.message);
      res.status(500).json({ success: false, message: 'Unable to verify this credential right now.' });
    }
  });

  member.get('/applications/me', async (req, res) => {
    try {
      await ready;
      const result = await pool.query(
        'SELECT status, observer_id, application_note, review_note, submitted_at, reviewed_at FROM public.observer_applications WHERE user_id = $1',
        [String(getUserId(req))]
      );
      res.json({ success: true, application: result.rows[0] || null });
    } catch (error) {
      console.error('Get observer application:', error.message);
      res.status(500).json({ success: false, message: 'Unable to load observer application.' });
    }
  });

  founder.get('/national-command-summary', async (req, res) => {
    try {
      await ready;
      const [applications, deployments, attendance, reports] = await Promise.all([
        pool.query(`
          SELECT
            COUNT(*)::int AS total_applications,
            COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
            COUNT(*) FILTER (WHERE status = 'under_review')::int AS under_review,
            COUNT(*) FILTER (WHERE status = 'needs_information')::int AS needs_information,
            COUNT(*) FILTER (WHERE status = 'approved')::int AS approved,
            COUNT(*) FILTER (WHERE status = 'rejected')::int AS rejected,
            COUNT(*) FILTER (WHERE status = 'suspended')::int AS suspended
          FROM public.observer_applications
        `),
        pool.query(`
          SELECT
            COUNT(*)::int AS total_assignments,
            COUNT(DISTINCT state_code)::int AS states_covered,
            COUNT(DISTINCT (state_code, lga_code))::int AS lgas_covered,
            COUNT(*) FILTER (WHERE status = 'assigned')::int AS assigned,
            COUNT(*) FILTER (WHERE status = 'accepted')::int AS accepted,
            COUNT(*) FILTER (WHERE status = 'in_progress')::int AS in_progress,
            COUNT(*) FILTER (WHERE status = 'completed')::int AS completed,
            COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled
          FROM public.observer_assignments
        `),
        pool.query(`
          SELECT
            COUNT(*)::int AS attendance_records,
            COUNT(*) FILTER (WHERE attendance_status IN ('present','late','checked_out'))::int AS checked_in
          FROM public.observer_attendance
        `),
        pool.query(`
          SELECT
            COUNT(*)::int AS total_reports,
            COUNT(*) FILTER (WHERE status IN ('submitted','under_review'))::int AS pending_reports
          FROM public.election_reports
        `)
      ]);
      res.json({
        success: true,
        generatedAt: new Date().toISOString(),
        applications: applications.rows[0],
        deployments: deployments.rows[0],
        attendance: attendance.rows[0],
        reports: reports.rows[0]
      });
    } catch (error) {
      console.error('National command summary:', error.message);
      res.status(500).json({ success: false, message: 'Unable to load national command summary.' });
    }
  });

  founder.get('/approved-members', async (req, res) => {
    try {
      await ready;
      const result = await pool.query(`
        SELECT a.user_id, a.observer_id, a.reviewed_at,
               p.membership_id, p.full_name, p.phone,
               p.state, p.lga, p.ward, p.polling_unit,
               p.state_code, p.lga_code, p.ward_code, p.polling_unit_code
        FROM public.observer_applications a
        JOIN public.member_profiles p ON p.user_id = a.user_id
        WHERE a.status = 'approved' AND a.observer_id IS NOT NULL
        ORDER BY p.full_name ASC
        LIMIT 1000
      `);
      res.json({ success: true, observers: result.rows });
    } catch (error) {
      console.error('List approved observers:', error.message);
      res.status(500).json({ success: false, message: 'Unable to load approved observers.' });
    }
  });

  founder.get('/applications', async (req, res) => {
    try {
      await ready;
      const status = ['pending','under_review','needs_information','approved','rejected','suspended'].includes(req.query.status) ? req.query.status : null;
      const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
      const result = await pool.query(`
        SELECT a.id, a.user_id, a.application_note, a.status, a.observer_id,
               a.review_note, a.submitted_at, a.reviewed_at,
               p.membership_id, p.full_name, p.phone, p.membership_category,
               p.state, p.lga, p.ward, p.polling_unit,
               u.email, u."emailVerified" AS email_verified,
               EXISTS (SELECT 1 FROM public.observer_application_documents d WHERE d.application_id = a.id) AS document_uploaded
        FROM public.observer_applications a
        JOIN public.member_profiles p ON p.user_id = a.user_id
        LEFT JOIN neon_auth."user" u ON u.id::text = a.user_id
        WHERE ($1::text IS NULL OR a.status = $1)
        ORDER BY CASE WHEN a.status IN ('pending','under_review','needs_information') THEN 0 ELSE 1 END,
                 a.submitted_at DESC
        LIMIT $2
      `, [status, limit]);
      res.json({ success: true, applications: result.rows });
    } catch (error) {
      console.error('List observer applications:', error.message);
      res.status(500).json({ success: false, message: 'Unable to load observer applications.' });
    }
  });

  founder.get('/applications/:id/document', async (req, res) => {
    try {
      await ready;
      const applicationId = Number.parseInt(req.params.id, 10);
      if (!Number.isSafeInteger(applicationId) || applicationId < 1) return res.status(400).json({ success: false, message: 'Invalid application ID.' });
      const result = await pool.query("SELECT mime_type,original_name,file_size,uploaded_at,object_key FROM public.observer_application_documents WHERE application_id = $1 LIMIT 1", [applicationId]);
      if (!result.rowCount) return res.status(404).json({ success: false, message: 'No identity document has been uploaded.' });
      const doc = result.rows[0];
      const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: privateBucket, Key: doc.object_key }), { expiresIn: 120 });
      res.set('Cache-Control','no-store');
      res.json({ success: true, document: { mime_type: doc.mime_type, original_name: doc.original_name, file_size: doc.file_size, uploaded_at: doc.uploaded_at, url } });
    } catch (error) {
      console.error('Founder observer document access:', error.message);
      res.status(500).json({ success: false, message: 'Unable to retrieve the identity document.' });
    }
  });

  founder.get('/applications/:id/history', async (req, res) => {
    try {
      await ready;
      const applicationId = Number.parseInt(req.params.id, 10);
      if (!Number.isSafeInteger(applicationId) || applicationId < 1) {
        return res.status(400).json({ success: false, message: 'Invalid application ID.' });
      }
      const exists = await pool.query(
        'SELECT id FROM public.observer_applications WHERE id = $1 LIMIT 1',
        [applicationId]
      );
      if (!exists.rowCount) {
        return res.status(404).json({ success: false, message: 'Application not found.' });
      }
      const result = await pool.query(`
        SELECT id, actor_user_id, action, previous_status, new_status, note, created_at
        FROM public.observer_application_events
        WHERE application_id = $1
        ORDER BY created_at DESC, id DESC
        LIMIT 100
      `, [applicationId]);
      res.json({ success: true, events: result.rows });
    } catch (error) {
      console.error('Observer application history:', error.message);
      res.status(500).json({ success: false, message: 'Unable to load application history.' });
    }
  });

  founder.patch('/applications/:id', async (req, res) => {
    const { status, reviewNote } = req.body || {};
    const allowed = ['under_review','needs_information','approved','rejected','suspended'];
    if (!allowed.includes(status)) return res.status(400).json({ success: false, message: 'Invalid review decision.' });
    if (typeof reviewNote === 'string' && reviewNote.length > 2000) return res.status(400).json({ success: false, message: 'Review note is too long.' });
    let client;
    try {
      await ready;
      client = await pool.connect();
      await client.query('BEGIN');
      const current = await client.query(
        'SELECT id, user_id, status, observer_id FROM public.observer_applications WHERE id = $1 FOR UPDATE',
        [req.params.id]
      );
      if (!current.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Application not found.' });
      }
      const appRow = current.rows[0];
      if (status === 'approved') {
        const identityDocument = await client.query(
          'SELECT id FROM public.observer_application_documents WHERE application_id = $1 LIMIT 1',
          [appRow.id]
        );
        if (!identityDocument.rowCount) {
          await client.query('ROLLBACK');
          return res.status(409).json({
            success: false,
            message: 'An identity document must be uploaded and reviewed before observer approval.'
          });
        }
        const account = await client.query(
          'SELECT "emailVerified" FROM neon_auth."user" WHERE id::text = $1 LIMIT 1',
          [appRow.user_id]
        );
        if (!account.rowCount || account.rows[0].emailVerified !== true) {
          await client.query('ROLLBACK');
          return res.status(409).json({
            success: false,
            message: 'This applicant must verify their email before observer approval.'
          });
        }
      }
      if (appRow.status === 'approved' && status !== 'suspended') {
        await client.query('ROLLBACK');
        return res.status(409).json({ success: false, message: 'Approved observer status cannot be changed through this action.' });
      }
      let observerId = appRow.observer_id;
      if (status === 'approved' && !observerId) {
        observerId = 'NPW-OBS-' + new Date().getFullYear() + '-' + crypto.randomBytes(5).toString('hex').toUpperCase();
      }
      const updated = await client.query(`
        UPDATE public.observer_applications
        SET status = $2, observer_id = $3, reviewed_by = $4,
            review_note = $5, reviewed_at = NOW(), updated_at = NOW()
        WHERE id = $1
        RETURNING id, user_id, status, observer_id, review_note, reviewed_at
      `, [req.params.id, status, observerId, String(getUserId(req)), typeof reviewNote === 'string' ? reviewNote.trim() || null : null]);
      await client.query(`
        INSERT INTO public.observer_application_events
          (application_id, actor_user_id, action, previous_status, new_status, note)
        VALUES ($1, $2, 'status_changed', $3, $4, $5)
      `, [
        updated.rows[0].id,
        String(getUserId(req)),
        appRow.status,
        status,
        typeof reviewNote === 'string' ? reviewNote.trim() || null : null
      ]);
      await client.query('COMMIT');
      res.json({ success: true, message: status === 'approved' ? 'Observer approved and identification number issued.' : 'Application review saved.', application: updated.rows[0] });
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      console.error('Review observer application:', error.message);
      res.status(500).json({ success: false, message: 'Unable to save observer decision.' });
    } finally {
      if (client) client.release();
    }
  });

  app.use('/api/observer', member);
  app.use('/api/observer-verification', publicVerification);
  app.use('/api/admin/observer-verification', founder);
}

module.exports = registerObserverVerificationRoutes;
