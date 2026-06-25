const cron = require('node-cron');
const {
  getAllActiveUsers,
  getUsersForRenewalReminder,
  getCycleTransactions,
  isPremium,
} = require('./supabase');
const {
  calculateBalance,
  formatDailyMorning,
  daysUntilPayday,
  getCycleStart,
  monthlyProgressReport,
  salaryCountdownMessage,
} = require('./budgetCalculator');
const { eveningCheckInMessage } = require('./messages');
const { sendMessage } = require('./whatsapp');
const { getWednesdayTip } = require('./claude');

const TZ = 'Africa/Johannesburg';

async function sendDailyMorningMessages() {
  const users = await getAllActiveUsers();

  for (const user of users) {
    if (!user.daily_messages_enabled) continue;

    try {
      const cycleStart = getCycleStart(user.payday_day);
      const transactions = await getCycleTransactions(user.id, cycleStart);
      const balance = calculateBalance(user, transactions);
      const msg = formatDailyMorning(user, balance, transactions);
      await sendMessage(user.phone, msg);
    } catch (err) {
      console.error(`Daily message failed for ${user.phone}:`, err.message);
    }
  }
}

async function sendWednesdayTips() {
  const users = await getAllActiveUsers();
  const tip = getWednesdayTip();

  for (const user of users) {
    if (!isPremium(user) || !user.daily_messages_enabled) continue;

    try {
      await sendMessage(
        user.phone,
        `Hey ${user.name || 'there'}! 💡\n\n${tip}`
      );
    } catch (err) {
      console.error(`Wednesday tip failed for ${user.phone}:`, err.message);
    }
  }
}

async function sendInactivityNudges() {
  const users = await getAllActiveUsers();
  const threeDaysAgo = new Date();
  threeDaysAgo.setDate(threeDaysAgo.getDate() - 3);

  for (const user of users) {
    if (!isPremium(user) || !user.daily_messages_enabled) continue;
    if (!user.last_active_at) continue;

    const lastActive = new Date(user.last_active_at);
    if (lastActive > threeDaysAgo) continue;

    try {
      await sendMessage(
        user.phone,
        `Hey ${user.name || 'friend'}! 👋\n` +
          `Haven't heard from you in a bit — everything ayoba?\n` +
          `Type BALANCE to check where you're at. No pressure! 💙`
      );
    } catch (err) {
      console.error(`Nudge failed for ${user.phone}:`, err.message);
    }
  }
}

async function sendSalaryCountdowns() {
  const users = await getAllActiveUsers();

  for (const user of users) {
    if (!isPremium(user) || !user.daily_messages_enabled) continue;

    const daysLeft = daysUntilPayday(user.payday_day);
    if (daysLeft > 15 || daysLeft < 1) continue;

    try {
      await sendMessage(
        user.phone,
        salaryCountdownMessage(user, daysLeft)
      );
    } catch (err) {
      console.error(`Countdown failed for ${user.phone}:`, err.message);
    }
  }
}

async function sendPaydayReports() {
  const users = await getAllActiveUsers();
  const today = new Date();
  const todayDay = today.getDate();

  for (const user of users) {
    if (Number(user.payday_day) !== todayDay) continue;
    if (!user.daily_messages_enabled) continue;

    try {
      const cycleStart = getCycleStart(user.payday_day);
      const transactions = await getCycleTransactions(user.id, cycleStart);
      const balance = calculateBalance(user, transactions);

      if (isPremium(user)) {
        const report = monthlyProgressReport(user, balance, transactions);
        await sendMessage(user.phone, report);
      } else {
        const cycleStartNew = new Date();
        const tx = await getCycleTransactions(user.id, cycleStartNew);
        const bal = calculateBalance(user, tx);
        await sendMessage(
          user.phone,
          `Payday! 🎉 New month, fresh start ${user.name || ''}!\n` +
            `Safe to spend today: R${bal.safeToday.toLocaleString('en-ZA')}`
        );
      }
    } catch (err) {
      console.error(`Payday report failed for ${user.phone}:`, err.message);
    }
  }
}

async function sendRenewalReminders() {
  const users = await getUsersForRenewalReminder();
  const link = process.env.FLUTTERWAVE_PAYMENT_LINK || '(payment link not set)';

  for (const user of users) {
    try {
      await sendMessage(
        user.phone,
        `Hey ${user.name || 'there'}! ⏰\n` +
          `Your PocketCoach Premium renews in 3 days (R39/month).\n` +
          `Pay here: ${link}\n` +
          `Then reply PAID to stay premium. Sharp! 💪`
      );
    } catch (err) {
      console.error(`Renewal reminder failed for ${user.phone}:`, err.message);
    }
  }
}

async function sendEveningCheckIns() {
  const users = await getAllActiveUsers();

  for (const user of users) {
    if (!user.daily_messages_enabled) continue;

    try {
      const cycleStart = getCycleStart(user.payday_day);
      const transactions = await getCycleTransactions(user.id, cycleStart);
      const balance = calculateBalance(user, transactions);
      const msg = eveningCheckInMessage(user, balance);
      await sendMessage(user.phone, msg);
    } catch (err) {
      console.error(`Evening check-in failed for ${user.phone}:`, err.message);
    }
  }
}

function startScheduler() {
  // Daily 7pm — evening check-in
  cron.schedule(
    '0 19 * * *',
    () => {
      console.log('[cron] Evening check-ins');
      sendEveningCheckIns().catch(console.error);
    },
    { timezone: TZ }
  );

  // Daily 8am — balance update
  cron.schedule(
    '0 8 * * *',
    () => {
      console.log('[cron] Daily morning messages');
      sendDailyMorningMessages().catch(console.error);
    },
    { timezone: TZ }
  );

  // Wednesday 9am — money tips (premium)
  cron.schedule(
    '0 9 * * 3',
    () => {
      console.log('[cron] Wednesday tips');
      sendWednesdayTips().catch(console.error);
    },
    { timezone: TZ }
  );

  // Daily 10am — inactivity nudge, salary countdown, payday reports, renewals
  cron.schedule(
    '0 10 * * *',
    () => {
      console.log('[cron] Daily checks');
      sendInactivityNudges().catch(console.error);
      sendSalaryCountdowns().catch(console.error);
      sendPaydayReports().catch(console.error);
      sendRenewalReminders().catch(console.error);
    },
    { timezone: TZ }
  );

  console.log('Scheduler started (Africa/Johannesburg)');
}

module.exports = {
  startScheduler,
  sendDailyMorningMessages,
  sendWednesdayTips,
  sendInactivityNudges,
  sendSalaryCountdowns,
  sendPaydayReports,
  sendRenewalReminders,
  sendEveningCheckIns,
};