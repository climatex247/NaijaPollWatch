'use strict';

const crypto = require('node:crypto');
const multer = require('multer');
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const BUCKET = 'npw-education-media';
const MAX_BYTES = 5 * 1024 * 1024;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1 },
  fileFilter(req, file, callback) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) return callback(new Error('Evidence must be a JPG, PNG or WebP image.'));
    callback(null, true);
  }
});

function inspectImage(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { mimeType: 'image/jpeg', ext: 'jpg' };
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return { mimeType: 'image/png', ext: 'png' };
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return { mimeType: 'image/webp', ext: 'webp' };
  return null;
}

module.exports = function registerIncidentEvidenceRoutes(app, { pool, authenticate, getUserId, s3Client }) {
  const s3 = s3Client || new S3Client({ forcePathStyle: true });

  async function authorisedIncident(reference, userId) {
    const result = await pool.query(
      'SELECT incident_reference, reporter_user_id FROM election_incidents WHERE incident_reference = $1',
      [reference]
    );
    if (!result.rowCount) return false;
    if (String(result.rows[0].reporter_user_id) === String(userId)) return true;
    const admin = await pool.query('SELECT 1 FROM admin_roles WHERE user_id = $1', [String(userId)]);
    return Boolean(admin.rowCount);
  }

  app.post('/api/incidents/:reference/evidence', authenticate, upload.single('photo'), async (req, res) => {
    let objectKey = null;
    let client = null;
    let committed = false;
    try {
      if (!req.file) return res.status(400).json({ success: false, message: 'Choose an evidence photograph.' });
      const image = inspectImage(req.file.buffer);
      if (!image) return res.status(400).json({ success: false, message: 'The uploaded file is not a valid JPG, PNG or WebP image.' });

      const uploadId = String(req.get('X-NPW-Evidence-ID') || '').trim();
      if (uploadId && !/^[a-f0-9-]{36}$/i.test(uploadId)) return res.status(400).json({ success: false, message: 'Invalid evidence upload ID.' });
      if (!(await authorisedIncident(req.params.reference, getUserId(req)))) return res.status(404).json({ success: false, message: 'Incident report not found or access denied.' });

      client = await pool.connect();
      await client.query('BEGIN');
      const locked = await client.query(
        'SELECT evidence FROM election_incidents WHERE incident_reference = $1 FOR UPDATE',
        [req.params.reference]
      );
      if (!locked.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Incident report not found.' });
      }
      const existing = Array.isArray(locked.rows[0].evidence) ? locked.rows[0].evidence : [];
      if (uploadId && existing.some(item => item && item.uploadId === uploadId)) {
        await client.query('COMMIT');
        committed = true;
        return res.json({ success: true, message: 'Evidence already received.', evidence: { filename: existing.find(item => item.uploadId === uploadId).filename } });
      }
      if (existing.length >= 10) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'A report can contain no more than 10 evidence items.' });
      }

      objectKey = 'incident-evidence/' + crypto.randomUUID() + '.' + image.ext;
      await s3.send(new PutObjectCommand({
        Bucket: BUCKET, Key: objectKey, Body: req.file.buffer,
        ContentType: image.mimeType, CacheControl: 'private, max-age=300'
      }));
      const evidence = {
        uploadId: uploadId || crypto.randomUUID(),
        filename: String(req.file.originalname || 'evidence').slice(0, 180).replace(/[\r\n]/g, ''),
        mimeType: image.mimeType,
        objectKey,
        description: String(req.body.description || '').trim().slice(0, 300),
        uploadedAt: new Date().toISOString()
      };
      await client.query(
        'UPDATE election_incidents SET evidence = COALESCE(evidence, \'[]\'::jsonb) || $2::jsonb WHERE incident_reference = $1',
        [req.params.reference, JSON.stringify([evidence])]
      );
      await client.query('COMMIT');
      committed = true;
      return res.status(201).json({
        success: true,
        message: 'Evidence photograph securely received.',
        evidence: { filename: evidence.filename, mimeType: evidence.mimeType, description: evidence.description, uploadedAt: evidence.uploadedAt }
      });
    } catch (error) {
      if (client && !committed) await client.query('ROLLBACK').catch(() => {});
      if (objectKey && !committed) await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: objectKey })).catch(() => {});
      console.error('Incident evidence upload failed:', error.message);
      return res.status(500).json({ success: false, message: 'Could not save the evidence photograph.' });
    } finally {
      if (client) client.release();
    }
  });

  app.get('/api/incidents/:reference/evidence/:index', authenticate, async (req, res) => {
    try {
      if (!(await authorisedIncident(req.params.reference, getUserId(req)))) return res.status(404).json({ success: false, message: 'Evidence is not available to this account.' });
      const result = await pool.query('SELECT evidence FROM election_incidents WHERE incident_reference = $1', [req.params.reference]);
      const index = Number(req.params.index);
      const items = result.rows[0] && Array.isArray(result.rows[0].evidence) ? result.rows[0].evidence : [];
      const evidence = Number.isInteger(index) && index >= 0 ? items[index] : null;
      if (!evidence || !evidence.objectKey) return res.status(404).json({ success: false, message: 'Evidence photograph not found.' });
      const object = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: evidence.objectKey }));
      const bytes = await object.Body.transformToByteArray();
      res.set('Cache-Control', 'private, no-store');
      res.type(evidence.mimeType || 'application/octet-stream');
      return res.send(Buffer.from(bytes));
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

module.exports.inspectImage = inspectImage;
