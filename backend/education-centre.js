const crypto = require('node:crypto');
const path = require('node:path');
const multer = require('multer');
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const BUCKET = 'npw-education-media';
const MAX_FILE_SIZE = 50 * 1024 * 1024;
const ALLOWED_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/gif',
  'video/mp4', 'video/webm', 'audio/mpeg', 'audio/mp4',
  'audio/wav', 'audio/ogg', 'application/pdf'
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE, files: 1 },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_TYPES.has(file.mimetype)) {
      return cb(new Error('Unsupported file type. Upload an image, video, audio file or PDF.'));
    }
    cb(null, true);
  }
});

function registerEducationRoutes(app, { pool, authenticate, getUserId }) {
  const s3 = new S3Client({ forcePathStyle: true });

  async function requireAdmin(req, res, next) {
    try {
      const result = await pool.query(
        'SELECT role FROM admin_roles WHERE user_id = $1',
        [getUserId(req)]
      );
      if (!result.rowCount) {
        return res.status(403).json({ success: false, message: 'Administrator access required.' });
      }
      req.adminRole = result.rows[0].role;
      next();
    } catch (error) {
      console.error('Education admin check failed:', error.message);
      res.status(500).json({ success: false, message: 'Could not verify administrator access.' });
    }
  }

  const ready = pool.query(`
    CREATE TABLE IF NOT EXISTS education_resources (
      id BIGSERIAL PRIMARY KEY,
      title VARCHAR(180) NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      media_type VARCHAR(20) NOT NULL,
      mime_type VARCHAR(120) NOT NULL,
      original_name VARCHAR(255) NOT NULL,
      object_key TEXT NOT NULL UNIQUE,
      created_by TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  app.get('/api/education/admin-access', authenticate, requireAdmin, (req, res) => {
    res.json({ success: true, canManage: true, role: req.adminRole });
  });

  app.get('/api/education', authenticate, async (req, res) => {
    try {
      await ready;
      const result = await pool.query(
        'SELECT id, title, description, media_type, mime_type, original_name, object_key, created_at FROM education_resources ORDER BY created_at DESC LIMIT 100'
      );
      const items = await Promise.all(result.rows.map(async row => {
        const command = new GetObjectCommand({ Bucket: BUCKET, Key: row.object_key });
        const url = await getSignedUrl(s3, command, { expiresIn: 3600 });
        const { object_key, ...resource } = row;
        return { ...resource, url };
      }));
      res.json({ success: true, resources: items });
    } catch (error) {
      console.error('Education listing failed:', error.message);
      res.status(500).json({ success: false, message: 'Unable to load educational resources.' });
    }
  });

  app.post('/api/education', authenticate, requireAdmin, upload.single('media'), async (req, res) => {
    try {
      await ready;
      if (!req.file) return res.status(400).json({ success: false, message: 'Choose a file to upload.' });
      const title = String(req.body.title || '').trim().slice(0, 180);
      const description = String(req.body.description || '').trim().slice(0, 5000);
      if (!title) return res.status(400).json({ success: false, message: 'Enter a title for this resource.' });

      const mediaType = req.file.mimetype.startsWith('image/') ? 'image'
        : req.file.mimetype.startsWith('video/') ? 'video'
        : req.file.mimetype.startsWith('audio/') ? 'audio' : 'document';
      const extension = path.extname(req.file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 12);
      const objectKey = `education/${Date.now()}-${crypto.randomUUID()}${extension}`;

      await s3.send(new PutObjectCommand({
        Bucket: BUCKET,
        Key: objectKey,
        Body: req.file.buffer,
        ContentType: req.file.mimetype
      }));

      const result = await pool.query(
        `INSERT INTO education_resources
          (title, description, media_type, mime_type, original_name, object_key, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, title, description, media_type, mime_type, original_name, created_at`,
        [title, description, mediaType, req.file.mimetype, req.file.originalname.slice(0, 255), objectKey, String(getUserId(req))]
      );

      const item = result.rows[0];
      item.url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET, Key: objectKey }), { expiresIn: 3600 });
      res.status(201).json({ success: true, resource: item });
    } catch (error) {
      console.error('Education upload failed:', error.message);
      res.status(500).json({ success: false, message: 'Upload failed. Please try again.' });
    }
  });

  app.delete('/api/education/:id', authenticate, requireAdmin, async (req, res) => {
    try {
      await ready;
      const result = await pool.query(
        'DELETE FROM education_resources WHERE id = $1 RETURNING object_key',
        [req.params.id]
      );
      if (!result.rowCount) return res.status(404).json({ success: false, message: 'Resource not found.' });
      await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: result.rows[0].object_key }));
      res.json({ success: true });
    } catch (error) {
      console.error('Education delete failed:', error.message);
      res.status(500).json({ success: false, message: 'Could not delete this resource.' });
    }
  });

  app.use('/api/education', (error, req, res, next) => {
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ success: false, message: 'Files must be 50 MB or smaller.' });
    }
    if (error) return res.status(400).json({ success: false, message: error.message || 'Invalid upload.' });
    next();
  });
}

module.exports = registerEducationRoutes;
