'use strict';

const express = require('express');
const crypto = require('node:crypto');
const rateLimit = require('express-rate-limit');

const PAYSTACK_API = 'https://api.paystack.co';

function registerPaystackDonationRoutes(app, { pool }) {
    const router = express.Router();

    const initializeDonationLimiter = rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 10,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        message: { success: false, message: 'Too many checkout attempts. Please wait and try again.' }
    });

    router.post('/initialize', initializeDonationLimiter, async (req, res) => {
        const secret = process.env.PAYSTACK_SECRET_KEY;
        if (!secret) return res.status(503).json({ success:false, message:'Donation checkout is being configured. Please try again later.' });

        const amountNaira = Number(req.body?.amount);
        const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
        const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0,160) : '';
        const message = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0,500) : '';

        if (!Number.isSafeInteger(amountNaira) || amountNaira < 100 || amountNaira > 10000000) {
            return res.status(400).json({ success:false, message:'Enter a donation between ₦100 and ₦10,000,000.' });
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({ success:false, message:'Enter a valid email address for your receipt.' });
        }

        const reference = 'NPW-DON-' + crypto.randomBytes(16).toString('hex');
        try {
            await pool.query(
                `INSERT INTO public.donation_payments
                    (reference, donor_name, donor_email, amount_kobo, currency, status, gateway)
                 VALUES ($1,$2,$3,$4,'NGN','pending','paystack')`,
                [reference, name || null, email, amountNaira * 100]
            );

            const response = await fetch(PAYSTACK_API + '/transaction/initialize', {
                method:'POST',
                headers:{ Authorization:'Bearer ' + secret, 'Content-Type':'application/json' },
                body:JSON.stringify({
                    email,
                    amount:String(amountNaira * 100),
                    currency:'NGN',
                    reference,
                    callback_url: process.env.PAYSTACK_CALLBACK_URL || (process.env.PUBLIC_APP_URL || 'https://naija-poll-watch-mt5b.onrender.com') + '/api/donations/verify',
                    metadata:{ custom_fields:[
                        {display_name:'Donor name', variable_name:'donor_name', value:name},
                        {display_name:'Message', variable_name:'donor_message', value:message}
                    ]}
                }),
                signal:AbortSignal.timeout(15000)
            });
            const payload = await response.json();
            if (!response.ok || payload.status !== true || !payload.data?.authorization_url) {
                await pool.query(
                    `UPDATE public.donation_payments SET status='failed', updated_at=NOW()
                     WHERE reference=$1 AND status='pending'`,
                    [reference]
                );
                console.error('Paystack initialization rejected:', payload.message || response.status);
                return res.status(502).json({ success:false, message:'Paystack could not start checkout. Please try again.' });
            }



            return res.json({ success:true, authorization_url:payload.data.authorization_url, reference });
        } catch (error) {
            await pool.query(
                `UPDATE public.donation_payments SET status='failed', updated_at=NOW()
                 WHERE reference=$1 AND status='pending'`,
                [reference]
            ).catch(() => {});
            console.error('Donation initialization failed:', error.message);
            return res.status(500).json({ success:false, message:'Unable to start donation checkout. Please try again.' });
        }
    });

    async function confirmTransaction(reference) {
        if (typeof reference !== 'string' || !/^NPW-DON-[a-f0-9]{32}$/.test(reference)) return false;
        const response = await fetch(PAYSTACK_API + '/transaction/verify/' + encodeURIComponent(reference), {
            headers:{ Authorization:'Bearer ' + process.env.PAYSTACK_SECRET_KEY },
            signal:AbortSignal.timeout(15000)
        });
        const payload = await response.json();
        if (!response.ok || payload.status !== true || payload.data?.status !== 'success' ||
            payload.data?.currency !== 'NGN' || !Number.isSafeInteger(payload.data?.amount)) return false;

        const result = await pool.query(
            `UPDATE public.donation_payments
             SET status='success', paid_at=COALESCE(paid_at,NOW()),
                 paystack_transaction_id=$2, channel=$3, updated_at=NOW()
             WHERE reference=$1 AND status <> 'success' AND amount_kobo=$4
             RETURNING reference`,
            [reference, String(payload.data.id), String(payload.data.channel || '').slice(0,80), payload.data.amount]
        );
        return result.rowCount > 0;
    }

    router.get('/verify', async (req, res) => {
        const reference = String(req.query.reference || req.query.trxref || '');
        try {
            const found = await pool.query(
                'SELECT status FROM public.donation_payments WHERE reference=$1',
                [reference]
            );
            if (!found.rowCount) return res.redirect('/donations/?payment=not-found');
            if (found.rows[0].status !== 'success') await confirmTransaction(reference);
            const current = await pool.query('SELECT status FROM public.donation_payments WHERE reference=$1',[reference]);
            return res.redirect('/donations/?payment=' + (current.rows[0]?.status === 'success' ? 'success' : 'pending'));
        } catch (error) {
            console.error('Donation verification failed:', error.message);
            return res.redirect('/donations/?payment=check');
        }
    });

    // Paystack webhooks are verified against the exact raw request bytes.
    router.post('/webhook', async (req, res) => {
        const secret = process.env.PAYSTACK_SECRET_KEY;
        const signature = req.headers['x-paystack-signature'];
        if (!secret || !signature || !Buffer.isBuffer(req.rawBody)) return res.sendStatus(400);
        const expected = crypto.createHmac('sha512', secret).update(req.rawBody).digest('hex');
        const a = Buffer.from(String(signature));
        const b = Buffer.from(expected);
        if (a.length !== b.length || !crypto.timingSafeEqual(a,b)) return res.sendStatus(401);

        try {
            const event = req.body || {};
            if (event.event === 'charge.success' && event.data?.reference) {
                await confirmTransaction(event.data.reference);
            }
            return res.sendStatus(200);
        } catch (error) {
            console.error('Paystack webhook processing failed:', error.message);
            return res.sendStatus(500);
        }
    });

    app.use('/api/donations', router);
    console.log('PAYSTACK DONATION ROUTES: READY');
}

module.exports = registerPaystackDonationRoutes;
