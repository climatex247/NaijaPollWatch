const express = require('express');

const ALLOWED_SETTINGS = new Set([
  'platformName',
  'announcement',
  'maintenanceMode',
  'registrationEnabled',
  'aiEnabled',
  'communityEnabled'
]);

const DEFAULT_SETTINGS = {
  platformName: 'Naija Poll Watch',
  announcement: '',
  maintenanceMode: false,
  registrationEnabled: true,
  aiEnabled: true,
  communityEnabled: true
};

function createAdminPlatformRouter({
  pool,
  authenticate,
  requireAdmin,
  getUserId
}) {
  if (!pool || !authenticate || !requireAdmin || !getUserId) {
    throw new Error(
      'Admin platform router requires pool, authenticate, requireAdmin and getUserId.'
    );
  }

  const router = express.Router();

  router.use(authenticate);
  router.use(requireAdmin);

  function parseSetting(value) {
    if (typeof value === 'string') {
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }
    return value;
  }

  async function writeAudit(req, action, targetType, targetId, details) {
    await pool.query(
      `INSERT INTO admin_audit_log
        (admin_id, action, target_type, target_id, details, ip_address)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
      [
        String(getUserId(req)),
        action,
        targetType,
        targetId || null,
        JSON.stringify(details || {}),
        req.ip || null
      ]
    );
  }

  // GET /api/admin/settings
  router.get('/settings', async (req, res) => {
    try {
      const result = await pool.query(
        `SELECT setting_key, setting_value
         FROM platform_settings`
      );

      const settings = { ...DEFAULT_SETTINGS };

      for (const row of result.rows) {
        if (ALLOWED_SETTINGS.has(row.setting_key)) {
          settings[row.setting_key] = parseSetting(row.setting_value);
        }
      }

      res.json({ success: true, settings });
    } catch (error) {
      console.error('Admin settings load failed:', error);
      res.status(500).json({
        success: false,
        message: 'Unable to load platform settings.'
      });
    }
  });

  // PUT /api/admin/settings
  router.put('/settings', async (req, res) => {
    const incoming = req.body || {};
    const updates = {};

    for (const key of ALLOWED_SETTINGS) {
      if (Object.prototype.hasOwnProperty.call(incoming, key)) {
        updates[key] = incoming[key];
      }
    }

    if (!Object.keys(updates).length) {
      return res.status(400).json({
        success: false,
        message: 'No valid settings were supplied.'
      });
    }

    if (
      Object.prototype.hasOwnProperty.call(updates, 'platformName') &&
      (typeof updates.platformName !== 'string' ||
       !updates.platformName.trim() ||
       updates.platformName.length > 100)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Platform name must contain 1–100 characters.'
      });
    }

    if (
      Object.prototype.hasOwnProperty.call(updates, 'announcement') &&
      (typeof updates.announcement !== 'string' ||
       updates.announcement.length > 2000)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Announcement must be a string of at most 2000 characters.'
      });
    }

    for (const key of [
      'maintenanceMode',
      'registrationEnabled',
      'aiEnabled',
      'communityEnabled'
    ]) {
      if (
        Object.prototype.hasOwnProperty.call(updates, key) &&
        typeof updates[key] !== 'boolean'
      ) {
        return res.status(400).json({
          success: false,
          message: `${key} must be true or false.`
        });
      }
    }

    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      for (const [key, value] of Object.entries(updates)) {
        await client.query(
          `INSERT INTO platform_settings
            (setting_key, setting_value, updated_by, updated_at)
           VALUES ($1, $2::jsonb, $3, NOW())
           ON CONFLICT (setting_key)
           DO UPDATE SET
             setting_value = EXCLUDED.setting_value,
             updated_by = EXCLUDED.updated_by,
             updated_at = NOW()`,
          [
            key,
            JSON.stringify(value),
            String(getUserId(req))
          ]
        );
      }

      await client.query(
        `INSERT INTO admin_audit_log
          (admin_id, action, target_type, target_id, details, ip_address)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
        [
          String(getUserId(req)),
          'platform.settings.updated',
          'platform_settings',
          null,
          JSON.stringify({ changed_keys: Object.keys(updates) }),
          req.ip || null
        ]
      );

      await client.query('COMMIT');

      res.json({
        success: true,
        message: 'Platform settings updated.',
        updated: Object.keys(updates)
      });
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Admin settings update failed:', error);

      res.status(500).json({
        success: false,
        message: 'Unable to save platform settings.'
      });
    } finally {
      client.release();
    }
  });

  // GET /api/admin/audit-logs
  router.get('/audit-logs', async (req, res) => {
    try {
      const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
      const limit = Math.min(
        100,
        Math.max(1, Number.parseInt(req.query.limit, 10) || 25)
      );
      const offset = (page - 1) * limit;

      const conditions = [];
      const values = [];

      function addCondition(sql, value) {
        values.push(value);
        conditions.push(sql.replace('?', `$${values.length}`));
      }

      if (req.query.admin) {
        addCondition(
          `(admin_id::text ILIKE ? OR admin_email ILIKE ?)`,
          `%${req.query.admin}%`
        );
        // The second placeholder is assigned separately below.
        const first = values.length;
        values.push(`%${req.query.admin}%`);
        conditions[conditions.length - 1] =
          `(admin_id::text ILIKE $${first} OR admin_email ILIKE $${values.length})`;
      }

      if (req.query.action) {
        addCondition('action ILIKE ?', `%${req.query.action}%`);
      }

      if (req.query.from) {
        addCondition('created_at >= ?::date', req.query.from);
      }

      if (req.query.to) {
        addCondition("created_at < (?::date + INTERVAL '1 day')", req.query.to);
      }

      const where = conditions.length
        ? `WHERE ${conditions.join(' AND ')}`
        : '';

      const count = await pool.query(
        `SELECT COUNT(*)::int AS total
         FROM admin_audit_log
         ${where}`,
        values
      );

      const rows = await pool.query(
        `SELECT
           admin_id,
           admin_email,
           action,
           target_type,
           target_id,
           details,
           ip_address,
           created_at
         FROM admin_audit_log
         ${where}
         ORDER BY created_at DESC
         LIMIT $${values.length + 1}
         OFFSET $${values.length + 2}`,
        [...values, limit, offset]
      );

      res.json({
        success: true,
        logs: rows.rows,
        total: count.rows[0].total,
        page,
        limit
      });
    } catch (error) {
      console.error('Admin audit log retrieval failed:', error);
      res.status(500).json({
        success: false,
        message: 'Unable to retrieve audit logs.'
      });
    }
  });

  return router;
}

module.exports = createAdminPlatformRouter;
