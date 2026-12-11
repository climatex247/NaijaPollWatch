const crypto = require('node:crypto');
const multer = require('multer');
const {
  S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand
} = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const BUCKET = 'npw-education-media';
const MAX_BYTES = 2 * 1024 * 1024;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      return cb(new Error('Choose a JPG, PNG or WebP image.'));
    }
    cb(null, true);
  }
});

function detectImage(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { type: 'image/jpeg', ext: 'jpg' };
  }
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) {
    return { type: 'image/png', ext: 'png' };
  }
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP') {
    return { type: 'image/webp', ext: 'webp' };
  }
  return null;
}

module.exports = function registerProfilePhotoRoutes(app, { pool, authenticate, getUserId }) {
  const s3 = new S3Client({ forcePathStyle: true });
  const ready = pool.query(
    'ALTER TABLE public.member_profiles ADD COLUMN IF NOT EXISTS profile_photo_key TEXT'
  );

  async function signedPhoto(key) {
    if (!key) return null;
    return getSignedUrl(s3, new GetObjectCommand({
      Bucket: BUCKET, Key: key
    }), { expiresIn: 3600 });
  }

  app.post('/api/members/profile/photos', authenticate, async (req, res) => {
    try {
      const admin = await pool.query(
        'SELECT role FROM public.admin_roles WHERE user_id = $1',
        [String(getUserId(req))]
      );
      if (!admin.rowCount || admin.rows[0].role !== 'super_admin') {
        return res.status(403).json({ success: false, message: 'Founder access is required to retrieve the member directory photographs.' });
      }
      await ready;
      const ids = Array.isArray(req.body?.userIds)
        ? [...new Set(req.body.userIds.map(value => String(value).trim()).filter(Boolean))].slice(0, 50)
        : [];
      if (!ids.length) return res.json({ success: true, photos: {} });
      const result = await pool.query(
        'SELECT user_id, profile_photo_key FROM public.member_profiles WHERE user_id = ANY($1::text[])',
        [ids]
      );
      const photos = {};
      await Promise.all(result.rows.map(async row => {
        photos[String(row.user_id)] = await signedPhoto(row.profile_photo_key);
      }));
      res.json({ success: true, photos });
    } catch (error) {
      console.error('Member photo batch retrieval failed:', error.message);
      res.status(500).json({ success: false, message: 'Unable to load member photographs.' });
    }
  });

  app.get('/api/members/profile/photo', authenticate, async (req, res) => {
    try {
      await ready;
      const result = await pool.query(
        'SELECT profile_photo_key FROM public.member_profiles WHERE user_id = $1',
        [String(getUserId(req))]
      );
      if (!result.rowCount) return res.status(404).json({ success: false, message: 'Membership profile not found.' });
      res.json({ success: true, photoUrl: await signedPhoto(result.rows[0].profile_photo_key) });
    } catch (error) {
      console.error('Profile photo retrieval failed:', error.message);
      res.status(500).json({ success: false, message: 'Unable to load profile photo.' });
    }
  });

  app.post('/api/members/profile/photo', authenticate, upload.single('photo'), async (req, res) => {
    let newKey = null;
    try {
      await ready;
      if (!req.file) return res.status(400).json({ success: false, message: 'Choose a profile photo first.' });
      const image = detectImage(req.file.buffer);
      if (!image) return res.status(400).json({ success: false, message: 'The selected file is not a valid JPG, PNG or WebP image.' });

      const userId = String(getUserId(req));
      const existing = await pool.query(
        'SELECT profile_photo_key FROM public.member_profiles WHERE user_id = $1',
        [userId]
      );
      if (!existing.rowCount) return res.status(404).json({ success: false, message: 'Complete your membership profile before adding a photo.' });

      newKey = `member-avatars/${crypto.createHash('sha256').update(userId).digest('hex')}/${crypto.randomUUID()}.${image.ext}`;
      await s3.send(new PutObjectCommand({
        Bucket: BUCKET, Key: newKey, Body: req.file.buffer,
        ContentType: image.type, CacheControl: 'private, max-age=300'
      }));
      await pool.query(
        'UPDATE public.member_profiles SET profile_photo_key = $2, updated_at = NOW() WHERE user_id = $1',
        [userId, newKey]
      );

      const oldKey = existing.rows[0].profile_photo_key;
      if (oldKey && oldKey !== newKey) {
        await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: oldKey })).catch(err => {
          console.error('Old profile photo cleanup failed:', err.message);
        });
      }
      res.status(201).json({ success: true, message: 'Profile photo saved.', photoUrl: await signedPhoto(newKey) });
    } catch (error) {
      if (newKey) await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: newKey })).catch(() => {});
      console.error('Profile photo upload failed:', error.message);
      res.status(500).json({ success: false, message: 'Photo upload failed. Please try again.' });
    }
  });

  app.delete('/api/members/profile/photo', authenticate, async (req, res) => {
    try {
      await ready;
      const userId = String(getUserId(req));
      const result = await pool.query(
        'SELECT profile_photo_key FROM public.member_profiles WHERE user_id = $1',
        [userId]
      );
      if (!result.rowCount) return res.status(404).json({ success: false, message: 'Membership profile not found.' });
      const oldKey = result.rows[0].profile_photo_key;
      await pool.query(
        'UPDATE public.member_profiles SET profile_photo_key = NULL, updated_at = NOW() WHERE user_id = $1',
        [userId]
      );
      if (oldKey) await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: oldKey }));
      res.json({ success: true, message: 'Profile photo removed.' });
    } catch (error) {
      console.error('Profile photo removal failed:', error.message);
      res.status(500).json({ success: false, message: 'Could not remove profile photo.' });
    }
  });

  app.use('/api/members/profile/photo', (error, req, res, next) => {
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ success: false, message: 'Profile photos must be 2 MB or smaller.' });
    }
    if (error) return res.status(400).json({ success: false, message: error.message || 'Invalid image upload.' });
    next();
  });
};
