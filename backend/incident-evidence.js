'use strict';

const crypto = require('node:crypto');
const multer = require('multer');
const {
  S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand
} = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const BUCKET = 'npw-education-media';
const MAX_BYTES = 5 * 1024 * 1024;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1 },
  fileFilter(req, file, callback) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      return callback(new Error('Evidence must be a JPG, PNG or WebP image.'));
    }
    callback(null, true);
  }
});

function inspectImage(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { mimeType: 'image/jpeg', ext: 'jpg' };
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return { mimeType: 'image/png', ext: 'png' };
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return { mimeType: 'image/webp', ext: 'webp' };
  return null;
}

module.exports = function registerIncidentEvidenceRoutes(app, { pool, authenticate, getUserId }) {
  const s3 = new S3Client({ forcePathStyle: true });

  async function accessIncident(reference, userId) {
    const result = await pool.query(
      'SELECT incident_reference, reporter_user_id, evidence FROM election_incidents WHERE incident_reference = $1',
      [reference]
    );
    if (!result.rowCount) return { status: 404 };
    const incident = result.rows[0];
    if (String(incident.reporter_user_id) === String(userId)) return { incident };
    const admin = await pool.query('SELECT 1 FROM admin_roles WHERE user_id = $1', [String(userId)]);
    return admin.rowCount ? { incident } : { status: 403 };
  }

  app.post('/api/incidents/:reference/evidence', authenticate, upload.single('photo'), async (req, res) => {
    let objectKey = null;
    try {
      if (!req.file) return res.status(400).json({ success: false, message: 'Choose an evidence photograph.' });
      const image = inspectImage(req.file.buffer);
      if (!image) return res.status(400).json({ success: false, message: 'The uploaded file is not a valid JPG, PNG or WebP image.' });
      const access = await accessIncident(req.params.reference, getUserId(req));
      if (!access.incident) return res.status(access.status).json({ success: false, message: access.status === 404 ? 'Incident report not found.' : 'You cannot add evidence to this report.' });
      const current = Array.isArray(access.incident.evidence) ? access.incident.evidence : [];
      if (current.length >= 10) return res.status(400).json({ success: false, message: 'A report can contain no more than 10 evidence items.' });
      const idempotency = String(req.get('X-NPW-Evidence-ID') || '').trim();
      if (idempotency && !/^[a-f0-9-]{36}$/i.test(idempotency)) return res.status(400).json({ success: false, message: 'Invalid evidence upload ID.' });
      if (idempotency && current.some(item => item.uploadId === idempotency)) return res.json({ success: true, message: 'Evidence already received.', evidence: current.find(item => item.uploadId === idempotency) });
      objectKey = 'incident-evidence/' + crypto.randomUUID() + '.' + image.ext;
      await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: objectKey, Body: req.file.buffer, ContentType: image.mimeType, CacheControl: 'private, max-age=300' }));
      const evidence = {
        uploadId: idempotency || crypto.randomUUID(),
        filename: String(req.file.originalname || 'evidence').slice(0, 180).replace(/[\\r\\n]/g, ''),
        mimeType: image.mimeType,
        objectKey,
        description: String(req.body.description || '').trim().slice(0, 300),
        uploadedAt: new Date().toISOString()
      };
      const updated = await pool.query(
        'UPDATE election_incidents SET evidence = COALESCE(evidence, \'[]\'::jsonb) || $2::jsonb WHERE incident_reference = $1 RETURNING evidence',
        [req.params.reference, JSON.stringify([evidence])]
      );
      return res.status(201).json({ success: true, message: 'Evidence photograph securely received.', evidence: updated.rows[0].evidence.at(-1) });
    } catch (error) {
      if (objectKey) await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: objectKey })).catch(() => {});
      console.error('Incident evidence upload failed:', error.message);
      return res.status(500).json({ success: false, message: 'Could not save the evidence photograph.' });
    }
  });

  app.get('/api/incidents/:reference/evidence/:index', authenticate, async (req, res) => {
    try {
      const access = await accessIncident(req.params.reference, getUserId(req));
      if (!access.incident) return res.status(access.status).json({ success: false, message: 'Evidence is not available to this account.' });
      const index = Number(req.params.index);
      const evidence = Array.isArray(access.incident.evidence) ? access.incident.evidence[index] : null;
      if (!Number.isInteger(index) || index < 0 || !evidence || !evidence.objectKey) return res.status(404).json({ success: false, message: 'Evidence photograph not found.' });
      const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET, Key: evidence.objectKey }), { expiresIn: 300 });
      return res.redirect(302, url);
    } catch (error) {
      console.error('Incident evidence retrieval failed:', error.message);
      return res.status(500).json({ success: false, message: 'Could not retrieve the evidence photograph.' });
    }
  });

  app.use('/api/incidents/:reference/evidence', (error, req, res, next) => {
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ success: false, message: 'Evidence photographs must be 5 MB or smaller.' });
    if (error) return res.status(400).json({ success: false, message: error.message || 'Invalid evidence upload.' });
    next();
  });
};
