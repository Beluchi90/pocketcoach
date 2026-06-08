require('dotenv').config();

const express = require('express');
const twilio = require('twilio');
const db = require('./supabase');
const { calculateBalance, getCycleStart } = require('./budgetCalculator');
const { buildUserProfile, canAfford } = require('./userContext');
const { generateCoachReply, calculateHealthScore, calculateSpendingVelocity } = require('./claude');
const { sendMessage, parseWebhookRequest } = require('./whatsapp');
const messages = require('./messages');
const { testSupabaseConnection } = require('./supabaseConnect');
const { startScheduler } = require('./scheduler');

const app = express();
app.use(express.urlencoded({ extended: false }));
app.use(express.json());

const PAYMENT_LINK = process.env.FLUTTERWAVE_PAYMENT_LINK || 'https://flutterwave.com/pay/pocketcoach';

// ============================================================
// RATE LIMITING — simple in-memory per user
// ============================================================
const rateLimitMap = new Map();

function isRateLimited(phone) {
  const now = Date.now();
  const windowMs = 60 * 1000; // 1 minute
  const maxRequests = 15;

  if (!rateLimitMap.has(phone)) {
    rateLimitMap.set(phone, { count: 1, resetAt: now + windowMs });
    return false;
  }

  const entry = rateLimitMap.get(phone);

  if (now > entry.resetAt) {
    rateLimitMap.set(phone, { count: 1, resetAt: now + windowMs });
    return false;
  }

  if (entry.count >= maxRequests) return true;

  entry.count++;
  return false;
}

// ============================================================
// PARSERS
// ============================================================

function parseFixedExpenses(text) {
  const expenses = [];
  const parts = text.split(/[,;\n]+/).map((p) => p.trim()).filter(Boolean);

  for (const part of parts) {
    const match = part.match(/(.+?)\s+(\d+(?:\.\d+)?)/);
    if (match) {
      expenses.push({ name: match[1].trim(), amount: Number(match[2]) });
    }
  }

  if (expenses.length === 0) {
    const amounts = text.match(/\d+(?:\.\d+)?/g) || [];
    amounts.slice(0, 5).forEach((amt, i) => {
      expenses.push({ name: `Expense ${i + 1}`, amount: Number(amt) });
    });
  }

  return expenses.slice(0, 8);
}

function parseIncome(text) {
  const match = text.replace(/[,\s]/g, '').match(/(\d+(?:\.\d+)?)/);
  return match ? Number(match[1]) : null;
}

function parsePayday(text) {
  const match = text.match(/\b([1-9]|[12]\d|3[01])\b/);
  return match ? Number(match[1]) : null;
}

function parseQuickSpend(text) {
  const t = text.trim();

  let m = t.match(/^spent\s+(\d+(?:\.\d+)?)\s*(.*)$/i);
  if (m) return { amount: Number(m[1]), description: (m[2] || 'Spend').trim() || 'Spend' };

  m = t.match(/^(\d+(?:\.\d+)?)\s+on\s+(.+)$/i);
  if (m) return { amount: Number(m[1]), description: m[2].trim() };

  m = t.match(/^([a-zA-Z]+)\s+(\d+(?:\.\d+)?)$/i);
  if (
    m &&
    !/^(balance|budget|help|upgrade|stop|start|paid|debt|goal|afford|testpremium|score|streak)$/i.test(m[1])
  ) {
    return { amount: Number(m[2]), description: m[1] };
  }

  return null;
}

function parseAffordQuery(text) {
  const m = text.match(/(?:can i afford|afford)\s+(.+?)\s+r?\s*(\d+(?:\.\d+)?)/i);
  if (m) return { item: m[1].trim(), amount: Number(m[2]) };

  const parts = text.replace(/^afford\s*/i, '').trim();
  const amountMatch = parts.match(/(\d+(?:\.\d+)?)\s*$/);
  if (amountMatch) {
    return {
      item: parts.replace(amountMatch[0], '').trim() || 'that',
      amount: Number(amountMatch[1]),
    };
  }
  return null;
}

// ============================================================
// CORE COACH REPLY — with conversation memory
// ============================================================
async function coachReply(userMessage, user, options = {}) {
  const profile = await buildUserProfile(db, user);

  // Update health score in background
  const newScore = calculateHealthScore(profile);
  if (newScore !== user.health_score) {
    db.updateHealthScore(user.phone, newScore).catch(() => {});
  }

  // Get conversation history for context
  const history = await db.getConversationHistory(user.id, user.phone, 8);

  // Generate Claude reply with full memory
  const reply = await generateCoachReply(userMessage, profile, options, history);

  if (!reply) throw new Error('Claude returned empty reply');

  // Save both messages to conversation history
  db.saveConversationMessage(user.id, user.phone, 'user', userMessage, options.intent).catch(() => {});
  db.saveConversationMessage(user.id, user.phone, 'assistant', reply, options.intent).catch(() => {});

  // Update streak for any interaction
  db.updateStreak(user.phone, user).catch(() => {});

  // Track event
  db.trackEvent(user.phone, 'coach_reply', { intent: options.intent }, user.id).catch(() => {});

  return reply;
}

// ============================================================
// ONBOARDING HANDLER
// ============================================================
async function handleOnboarding(user, text) {
  const phone = user.phone;
  const step = db.getConversationStep(user);
  const name = user.name;

  if (step === 'awaiting_name') {
    if (messages.isGreeting(text)) return messages.greetingMessage();

    const parsedName = messages.extractNameFromText(text);
    if (!parsedName) return messages.greetingMessage();

    await db.updateUser(phone, { name: parsedName, onboarding_state: 'awaiting_income' });
    db.trackEvent(phone, 'onboarding_name_set', { name: parsedName }).catch(() => {});
    return messages.afterNameMessage(parsedName);
  }

  if (step === 'awaiting_income') {
    const income = parseIncome(text);
    if (!income) return messages.incomeRetryMessage(name);
    await db.updateUser(phone, { monthly_income: income, onboarding_state: 'awaiting_payday' });
    return messages.afterIncomeMessage(name || 'friend', income);
  }

  if (step === 'awaiting_payday') {
    const day = parsePayday(text);
    if (!day || day < 1 || day > 31) return messages.paydayRetryMessage();
    await db.updateUser(phone, { payday_day: day, onboarding_state: 'awaiting_expenses' });
    return messages.afterPaydayMessage();
  }

  if (step === 'awaiting_expenses') {
    const expenses = parseFixedExpenses(text);
    if (expenses.length < 1) return messages.expensesRetryMessage();

    const updated = await db.updateUser(phone, {
      fixed_expenses: expenses,
      onboarding_state: 'complete',
    });

    const cycleStart = getCycleStart(updated.payday_day);
    const transactions = await db.getCycleTransactions(updated.id, cycleStart);
    const balance = calculateBalance(updated, transactions);

    db.trackEvent(phone, 'onboarding_complete', {}, updated.id).catch(() => {});

    // Save onboarding completion to conversation memory
    const reveal = messages.formatMaliReveal(updated, balance);
    db.saveConversationMessage(updated.id, phone, 'assistant', reveal, 'onboarding_complete').catch(() => {});

    return reveal;
  }

  return null;
}

// ============================================================
// COMMAND HANDLER
// ============================================================
async function handleCommand(user, text) {
  const upper = text.toUpperCase().trim();
  const phone = user.phone;

  // ── TESTPREMIUM ──────────────────────────────────────────
  if (upper === 'TESTPREMIUM') {
    const updated = await db.activateTestPremium(phone);
    db.trackEvent(phone, 'test_premium_activated', {}, user.id).catch(() => {});
    return messages.testPremiumMessage(updated.name, updated.premium_until);
  }

  // ── HELP ─────────────────────────────────────────────────
  if (upper === 'HELP') return messages.helpMessage(db.isPremium(user));

  // ── UPGRADE ──────────────────────────────────────────────
  if (upper === 'UPGRADE' || upper.startsWith('UPGRADE ')) {
    db.trackEvent(phone, 'upgrade_viewed', {}, user.id).catch(() => {});
    return messages.upgradeMessage(PAYMENT_LINK);
  }

  // ── PAID ─────────────────────────────────────────────────
  if (upper === 'PAID') {
    const updated = await db.activatePremium(phone);
    db.trackEvent(phone, 'premium_activated', {}, user.id).catch(() => {});
    return (
      `Premium is live ${updated.name || 'friend'}! 🎉\n\n` +
      `Try AFFORD KFC 120, DEBT or GOAL\n` +
      `Your daily coaching starts tomorrow at 8am.`
    );
  }

  // ── STOP ─────────────────────────────────────────────────
  if (upper === 'STOP') {
    await db.updateUser(phone, { daily_messages_enabled: false });
    return messages.stopMessage();
  }

  // ── START ────────────────────────────────────────────────
  if (upper === 'START') {
    await db.updateUser(phone, { daily_messages_enabled: true });
    return messages.startMessage();
  }

  // ── SCORE ────────────────────────────────────────────────
  if (upper === 'SCORE') {
    return coachReply(text, user, { intent: 'health_score' });
  }

  // ── STREAK ───────────────────────────────────────────────
  if (upper === 'STREAK') {
    return coachReply(text, user, { intent: 'streak' });
  }

  // ── BALANCE ──────────────────────────────────────────────
  if (upper === 'BALANCE') {
    db.trackEvent(phone, 'command_balance', {}, user.id).catch(() => {});
    return coachReply(text, user, { intent: 'balance' });
  }

  // ── BUDGET ───────────────────────────────────────────────
  if (upper === 'BUDGET') {
    db.trackEvent(phone, 'command_budget', {}, user.id).catch(() => {});
    return coachReply(text, user, { intent: 'budget_summary' });
  }

  // ── SPENT ────────────────────────────────────────────────
  if (upper.startsWith('SPENT ') || upper === 'SPENT') {
    const amountMatch = text.match(/(\d+(?:\.\d+)?)/);
    const amount = amountMatch ? Number(amountMatch[1]) : null;
    if (!amount) return messages.spentAskAmountMessage();

    const desc = text.replace(/spent\s*/i, '').replace(String(amount), '').trim() || 'Spend';
    await db.logTransaction(user.id, amount, desc);
    await db.updateUser(phone, { total_spends_logged: (user.total_spends_logged || 0) + 1 });
    user = (await db.getUserByPhone(phone)) || user;

    db.trackEvent(phone, 'spend_logged', { amount, description: desc }, user.id).catch(() => {});

    return coachReply(text, user, {
      intent: 'spent',
      action: { type: 'logged_spend', amount, description: desc },
    });
  }

  // ── AFFORD ───────────────────────────────────────────────
  if (upper.startsWith('AFFORD') || text.toLowerCase().includes('can i afford')) {
    if (!db.isPremium(user)) return messages.requirePremiumMessage(PAYMENT_LINK);

    const parsed = parseAffordQuery(text);
    if (!parsed?.amount) return 'Try: AFFORD KFC 120';

    const cycleStart = getCycleStart(user.payday_day);
    const tx = await db.getCycleTransactions(user.id, cycleStart);
    const balance = calculateBalance(user, tx);
    const result = canAfford(user, balance, parsed.amount);

    db.trackEvent(phone, 'afford_check', { item: parsed.item, amount: parsed.amount }, user.id).catch(() => {});

    return coachReply(text, user, {
      intent: 'afford',
      action: {
        type: 'afford_check',
        item: parsed.item,
        cost: parsed.amount,
        can_afford: result.canAfford,
        remaining_after: result.remainingAfter,
        safe_per_day_after: result.safePerDayAfter,
      },
    });
  }

  // ── DEBT ─────────────────────────────────────────────────
  if (upper.startsWith('DEBT')) {
    if (!db.isPremium(user)) return messages.requirePremiumMessage(PAYMENT_LINK);

    const addMatch = text.match(/DEBT\s+ADD\s+(.+?)\s+(\d+(?:\.\d+)?)\s*(\d+(?:\.\d+)?)?/i);
    if (addMatch) {
      await db.addDebt(user.id, addMatch[1].trim(), addMatch[2], addMatch[3] || 0);
      user = (await db.getUserByPhone(phone)) || user;
      return coachReply(text, user, {
        intent: 'debt',
        action: {
          type: 'debt_added',
          name: addMatch[1].trim(),
          balance: Number(addMatch[2]),
          interest_rate: Number(addMatch[3] || 0),
        },
      });
    }

    return coachReply(text, user, { intent: 'debt', action: { type: 'debt_summary' } });
  }

  // ── GOAL ─────────────────────────────────────────────────
  if (upper.startsWith('GOAL')) {
    if (!db.isPremium(user)) return messages.requirePremiumMessage(PAYMENT_LINK);

    const addMatch = text.match(/GOAL\s+ADD\s+(.+?)\s+(\d+(?:\.\d+)?)/i);
    if (addMatch) {
      await db.addGoal(user.id, addMatch[1].trim(), addMatch[2]);
      user = (await db.getUserByPhone(phone)) || user;
      return coachReply(text, user, {
        intent: 'goal',
        action: { type: 'goal_added', name: addMatch[1].trim(), target: Number(addMatch[2]) },
      });
    }

    const saveMatch = text.match(/GOAL\s+SAVE\s+(.+?)\s+(\d+(?:\.\d+)?)/i);
    if (saveMatch) {
      const updated = await db.addGoalContribution(user.id, saveMatch[1].trim(), saveMatch[2]);
      if (!updated) return `Could not find that goal. Type GOAL to see yours.`;
      user = (await db.getUserByPhone(phone)) || user;
      return coachReply(text, user, {
        intent: 'goal',
        action: { type: 'goal_contribution', name: saveMatch[1].trim(), amount: Number(saveMatch[2]) },
      });
    }

    return coachReply(text, user, { intent: 'goal', action: { type: 'goal_summary' } });
  }

  return null;
}

// ============================================================
// NATURAL LANGUAGE INTENT DETECTION
// Handles messages that don't match commands
// ============================================================
async function handleNaturalLanguage(user, text) {
  const lower = text.toLowerCase();

  // Quick spend patterns
  const spend = parseQuickSpend(text);
  if (spend) {
    await db.logTransaction(user.id, spend.amount, spend.description);
    await db.updateUser(user.phone, { total_spends_logged: (user.total_spends_logged || 0) + 1 });
    user = (await db.getUserByPhone(user.phone)) || user;
    db.trackEvent(user.phone, 'natural_spend_logged', { amount: spend.amount }, user.id).catch(() => {});
    return coachReply(text, user, {
      intent: 'spent',
      action: { type: 'logged_spend', amount: spend.amount, description: spend.description },
    });
  }

  // Balance intent
  if (/how much|what.*left|balance|money left|remaining|afford today/i.test(lower)) {
    return coachReply(text, user, { intent: 'balance' });
  }

  // Afford intent
  if (/can i (buy|afford|get|spend)|is it okay to (buy|spend)/i.test(lower)) {
    if (!db.isPremium(user)) return messages.requirePremiumMessage(PAYMENT_LINK);
    return coachReply(text, user, { intent: 'afford_general' });
  }

  // Stress/general money concern
  if (/stressed|worried|broke|no money|struggling|tight|help/i.test(lower)) {
    return coachReply(text, user, { intent: 'financial_stress' });
  }

  // General conversation — let Claude handle it with full context
  return coachReply(text, user, { intent: 'general' });
}

// ============================================================
// MAIN MESSAGE PROCESSOR
// ============================================================
async function processMessage(from, body) {
  const text = (body || '').trim();
  if (!text) return;

  const phone = db.normalizePhone(from);

  // Rate limiting
  if (isRateLimited(phone)) {
    await sendMessage(from, 'Taking a breath here. Send a message in a minute.');
    return;
  }

  let user = await db.getOrCreateUser(phone);
  await db.touchActivity(phone);
  user = (await db.getUserByPhone(phone)) || user;

  const step = db.getConversationStep(user);
  let reply;

  try {
    const upper = text.toUpperCase().trim();

    // Template commands that never go to Claude
    const TEMPLATE_COMMANDS = new Set(['HELP', 'UPGRADE', 'PAID', 'STOP', 'START', 'TESTPREMIUM']);

    if (TEMPLATE_COMMANDS.has(upper)) {
      reply = await handleCommand(user, text);
    } else if (step !== 'complete') {
      reply = await handleOnboarding(user, text);
    } else {
      // Try command handler first
      reply = await handleCommand(user, text);

      // Fall through to natural language
      if (!reply) {
        reply = await handleNaturalLanguage(user, text);
      }
    }
  } catch (err) {
    console.error('processMessage error:', err.message);
    db.trackEvent(phone, 'error', { message: err.message }).catch(() => {});
    reply = messages.fallbackMessage(step);
  }

  await sendMessage(from, reply || messages.fallbackMessage(step));
}

// ============================================================
// WEBHOOK HANDLER
// ============================================================
async function handleTwilioWebhook(req, res) {
  // Respond to Twilio immediately
  res.status(200).type('text/xml').send('<Response></Response>');

  const { body, from } = parseWebhookRequest(req);
  const phone = from ? db.normalizePhone(from) : null;

  try {
    if (!from) {
      console.warn('Webhook missing From field');
      return;
    }

    const user = phone ? await db.getUserByPhone(phone) : null;
    const step = user ? db.getConversationStep(user) : 'awaiting_name';
    console.log(`[${new Date().toISOString()}] ${from}: "${body}" [${db.getStorageMode()}] [step: ${step}]`);

    await processMessage(from, body);
  } catch (err) {
    console.error('Webhook error:', err);
    if (from) {
      try {
        await sendMessage(from, messages.fallbackMessage(null));
      } catch (sendErr) {
        console.error('Could not send fallback:', sendErr.message);
      }
    }
  }
}

// ============================================================
// ROUTES
// ============================================================
app.get('/', (_req, res) => res.send('PocketCoach is running 🏃'));

app.get('/health', async (_req, res) => {
  res.json({
    status: 'ok',
    service: 'PocketCoach',
    storage: db.getStorageMode(),
    claude: Boolean(process.env.ANTHROPIC_API_KEY),
    timestamp: new Date().toISOString(),
  });
});

app.post('/webhook', handleTwilioWebhook);
app.post('/webhook/whatsapp', handleTwilioWebhook);

// ============================================================
// STARTUP
// ============================================================
const PORT = process.env.PORT || 3000;

app.listen(PORT, async () => {
  console.log(`\nPocketCoach listening on port ${PORT}`);
  console.log(`Claude: ${process.env.ANTHROPIC_API_KEY ? 'enabled' : 'DISABLED'}`);
  console.log(`Payment link: ${process.env.FLUTTERWAVE_PAYMENT_LINK ? 'configured' : 'not set'}\n`);

  try {
    const result = await testSupabaseConnection();
    if (result.ok) {
      db.setSupabaseReady();
      console.log('Storage: supabase (primary) with memory fallback\n');
    } else {
      console.log('Storage: memory only (Supabase unavailable)\n');
    }
  } catch (err) {
    console.error('Supabase test error:', err.message);
  }

  startScheduler();
});