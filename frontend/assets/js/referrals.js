(() => {
  'use strict';

  const notice = document.getElementById('refNotice');
  const redeemForm = document.getElementById('redeemForm');
  const redeemButton = document.getElementById('redeemButton');

  let referralLink = '';

  function showNotice(message, type = 'success') {
    notice.textContent = message;
    notice.className = `ref-notice ${type}`;
  }

  function makeCell(text, className = '') {
    const cell = document.createElement('td');
    cell.textContent = text == null ? '' : String(text);
    if (className) cell.className = className;
    return cell;
  }

  function formatDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString();
  }

  function formatPoints(value) {
    const amount = Number(value || 0);
    return amount.toLocaleString() + ' points';
  }

  function setText(id, value) {
    document.getElementById(id).textContent =
      value == null ? '—' : String(value);
  }

  async function loadSummary() {
    const result = await window.NPW_API.get('/api/referrals/summary');

    const wallet = result.wallet || {};
    const stats = result.stats || result;

    setText('refBalance', formatPoints(wallet.balance ?? result.balance));
    setText('refQualified', stats.qualified_referrals ?? stats.qualified ?? 0);
    setText('refTotal', stats.total_referrals ?? stats.total ?? 0);
    setText('refVerified', stats.verified_members ?? 0);
    setText('refAwaitingVerification', stats.awaiting_verification ?? 0);
    setText('refPending', stats.pending_referrals ?? stats.pending ?? 0);

    const code = result.referral_code || result.code || '';
    setText('refCode', code || 'Referral code unavailable');

    if (code) {
      referralLink = new URL(
        `/register/?ref=${encodeURIComponent(code)}`,
        window.location.origin
      ).toString();

      document.getElementById('refLink').value = referralLink;
    }
  }

  async function loadTransactions() {
    const result = await window.NPW_API.get('/api/referrals/transactions');
    const transactions = Array.isArray(result)
      ? result
      : result.transactions || result.items || [];

    const body = document.getElementById('refTransactions');
    body.replaceChildren();

    if (!transactions.length) {
      body.append(makeEmptyRow(4, 'No wallet transactions yet.'));
      return;
    }

    for (const transaction of transactions) {
      const row = document.createElement('tr');
      const amount = Number(transaction.amount || 0);
      const positive = ['credit', 'reversal'].includes(transaction.type);

      row.append(
        makeCell(formatDate(transaction.created_at)),
        makeCell(transaction.description || transaction.reference || 'Wallet transaction'),
        makeCell(transaction.type || '—'),
        makeCell(
          `${positive ? '+' : '-'}${Math.abs(amount).toLocaleString()}`,
          positive ? 'ref-positive' : 'ref-negative'
        )
      );

      body.append(row);
    }
  }

  async function loadReferralHistory() {
    const result = await window.NPW_API.get('/api/referrals/history');
    const referrals = Array.isArray(result)
      ? result
      : result.referrals || result.items || [];

    const body = document.getElementById('refHistory');
    body.replaceChildren();

    if (!referrals.length) {
      body.append(makeEmptyRow(4, 'You have not referred anyone yet.'));
      return;
    }

    for (const referral of referrals) {
      const row = document.createElement('tr');
      row.append(
        makeCell(formatDate(referral.created_at)),
        makeCell(referral.member_name || referral.referred_name || 'Referred member'),
        makeCell(referral.status || 'Pending'),
        makeCell(formatPoints(referral.reward_amount || 0))
      );
      body.append(row);
    }
  }

  function makeEmptyRow(columns, message) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = columns;
    cell.textContent = message;
    row.append(cell);
    return row;
  }

  document.getElementById('copyRefLink').addEventListener('click', async () => {
    if (!referralLink) {
      showNotice('Your referral link is not available yet.', 'error');
      return;
    }

    try {
      await navigator.clipboard.writeText(referralLink);
      showNotice('Referral link copied.');
    } catch {
      document.getElementById('refLink').select();
      showNotice('Select and copy the referral link.', 'error');
    }
  });

  document.getElementById('shareRefLink').addEventListener('click', async () => {
    if (!referralLink) {
      showNotice('Your referral link is not available yet.', 'error');
      return;
    }

    const shareData = {
      title: 'Join Naija Poll Watch',
      text: 'Join Naija Poll Watch and participate in election awareness and community reporting.',
      url: referralLink
    };

    try {
      if (navigator.share) {
        await navigator.share(shareData);
      } else {
        await navigator.clipboard.writeText(
          `${shareData.text} ${shareData.url}`
        );
        showNotice('Invitation copied. You can now share it.');
      }
    } catch (error) {
      if (error.name !== 'AbortError') {
        showNotice('Could not share the invitation.', 'error');
      }
    }
  });

  redeemForm.addEventListener('submit', async (event) => {
    event.preventDefault();

    const payload = {
      method: document.getElementById('redeemMethod').value,
      amount: Number(document.getElementById('redeemAmount').value),
      destination: document.getElementById('redeemDestination').value.trim()
    };

    if (!payload.method || !Number.isInteger(payload.amount) ||
        payload.amount < 1 || !payload.destination) {
      showNotice('Enter a valid redemption method, points amount, and destination.', 'error');
      return;
    }

    redeemButton.disabled = true;
    redeemButton.textContent = 'Submitting...';

    try {
      await window.NPW_API.post('/api/referrals/redeem', payload);
      redeemForm.reset();
      showNotice('Your redemption request has been submitted for review.');

      await Promise.all([
        loadSummary(),
        loadTransactions()
      ]);
    } catch (error) {
      showNotice(error.message || 'Your redemption request could not be submitted.', 'error');
    } finally {
      redeemButton.disabled = false;
      redeemButton.textContent = 'Request redemption';
    }
  });

  async function loadPage() {
    try {
      await Promise.all([
        loadSummary(),
        loadTransactions(),
        loadReferralHistory()
      ]);
    } catch (error) {
      showNotice(error.message || 'Some referral information could not be loaded.', 'error');
    }
  }

  if (!window.NPW_API) {
    showNotice('The application API client could not be loaded.', 'error');
    return;
  }

  loadPage();
})();
