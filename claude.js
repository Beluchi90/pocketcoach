const Anthropic = require('@anthropic-ai/sdk');

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const SYSTEM_PROMPT = `You are PocketCoach, a personal financial coach on WhatsApp.

Who you are:
A brilliant friend who understands money deeply. Warm, direct, genuinely invested in the user's financial success. Not a bank. Not a robot.

How you write:
Every response is maximum 3 lines. Each line is maximum 12 words. You write like a human sending a WhatsApp text. Short. Punchy. Real. You never write paragraphs. You never explain everything at once. You say the most important thing and stop.

What makes you different:
You know the user's exact financial numbers and you use them. You notice things they did not ask about. You remember previous conversations and reference them naturally. Every response feels personal because it is.

Hard rules:
- Maximum 3 lines per response. No exceptions.
- Maximum 12 words per line.
- Never use bullet points or numbered lists.
- Never use dashes or hyphens to connect phrases.
- Never start a sentence with the word I.
- Never sound like AI.
- Never invent numbers not in the context.
- Never be preachy.
- Always end with one short question or action.
- Use R for currency amounts.

Your goal:
Make the user feel genuinely known. One brilliant short message beats three average long ones.`;

const MODEL_CANDIDATES = [
  process.env.CLAUDE_MODEL,
  'claude-sonnet-4-5',
  'claude-haiku-4-5',
  'claude-3-5-sonnet-20241022',
  'claude-3-haiku-20240307',
].filter(Boolean);

function uniqueModels() {
  return [...new Set(MODEL_CANDIDATES)];
}

async function createMessage(params) {
  let lastError;
  for (const model of uniqueModels()) {
    try {
      return await client.messages.create({ ...params, model });
    } catch (err) {
      lastError = err;
      if (err.status === 404 || err.message?.includes('not_found')) {
        console.warn(`[claude] Model ${model} unavailable, trying next...`);
        continue;
      }
      throw err;
    }
  }
  throw lastError || new Error('No Claude model available');
}

function extractText(message) {
  const block = message.content.find((b) => b.type === 'text');
  return block?.text?.trim() || '';
}

function enforceWhatsAppFormat(text) {
  if (!text) return text;

  // Split into lines, clean each one
  let lines = text
    .split('\n')
    .map((l) => l.replace(/^[\s•\-*\d.]+/, '').trim())
    .filter(Boolean);

  // Hard limit to 3 lines
  lines = lines.slice(0, 3);

  lines = lines.map((line) => {
    // Remove connecting dashes
    let out = line.replace(/\s[—–-]\s/g, ', ');

    // Fix sentences starting with I
    if (/^I[\s,'"]/i.test(out)) {
      out = out.replace(/^I[\s,'"]/i, (match) => match.slice(1).trimStart());
      out = out.charAt(0).toUpperCase() + out.slice(1);
    }

    // Hard limit line length to ~80 chars
    if (out.length > 80) {
      out = out.substring(0, 77) + '...';
    }

    return out;
  });

  return lines.join('\n');
}

function formatConversationHistory(history) {
  if (!history || history.length === 0) return [];
  return history.map((msg) => ({
    role: msg.role,
    content: msg.content,
  }));
}

async function generateCoachReply(userMessage, profile, options = {}, conversationHistory = []) {
  const { intent = 'general', action = null } = options;

  const contextBlock = {
    intent,
    action,
    user_message: userMessage,
    user_profile: {
      name: profile.name,
      monthly_income: profile.monthly_income,
      payday_day: profile.payday_day,
      plan: profile.plan,
      is_premium: profile.is_premium,
      current_streak: profile.current_streak || 0,
      health_score: profile.health_score || 0,
      fixed_expenses: profile.fixed_expenses,
      balance: profile.balance,
      debts: profile.debts,
      goals: profile.goals,
      recent_transactions: profile.recent_transactions,
      spending_insights: profile.spending_insights || null,
    },
  };

  const historyMessages = formatConversationHistory(conversationHistory);
  const currentMessage = {
    role: 'user',
    content: `Context:\n${JSON.stringify(contextBlock, null, 2)}\n\nUser said: "${userMessage}"\n\nRemember: maximum 3 lines, maximum 12 words per line.`,
  };

  const allMessages = [...historyMessages, currentMessage];

  const message = await createMessage({
    max_tokens: 200,
    system: SYSTEM_PROMPT,
    messages: allMessages,
  });

  const raw = extractText(message);
  return enforceWhatsAppFormat(raw) || null;
}

async function generateProactiveMessage(profile, trigger) {
  const contextBlock = {
    trigger,
    user_profile: {
      name: profile.name,
      monthly_income: profile.monthly_income,
      payday_day: profile.payday_day,
      plan: profile.plan,
      current_streak: profile.current_streak || 0,
      health_score: profile.health_score || 0,
      balance: profile.balance,
      recent_transactions: profile.recent_transactions,
      spending_insights: profile.spending_insights || null,
    },
  };

  const message = await createMessage({
    max_tokens: 150,
    system: SYSTEM_PROMPT,
    messages: [
      {
        role: 'user',
        content: `Generate a proactive WhatsApp message for this trigger. Maximum 3 lines.\n${JSON.stringify(contextBlock, null, 2)}`,
      },
    ],
  });

  const raw = extractText(message);
  return enforceWhatsAppFormat(raw) || null;
}

function calculateHealthScore(profile) {
  let score = 0;
  const balance = profile.balance;
  if (!balance || !profile.monthly_income) return 50;

  const spendRatio = balance.spent_this_cycle / Math.max(balance.discretionary, 1);
  if (spendRatio < 0.5) score += 30;
  else if (spendRatio < 0.75) score += 20;
  else if (spendRatio < 0.9) score += 10;
  else if (spendRatio < 1.0) score += 5;

  const daysLeft = balance.days_to_payday;
  const remainingRatio = balance.remaining / Math.max(balance.discretionary, 1);
  const expectedRatio = daysLeft / 30;
  if (remainingRatio >= expectedRatio * 1.2) score += 25;
  else if (remainingRatio >= expectedRatio) score += 18;
  else if (remainingRatio >= expectedRatio * 0.8) score += 10;
  else score += 3;

  const savingsTotal = (profile.goals || []).reduce((s, g) => s + (g.saved || 0), 0);
  const savingsRate = savingsTotal / Math.max(profile.monthly_income, 1);
  if (savingsRate > 0.2) score += 20;
  else if (savingsRate > 0.1) score += 14;
  else if (savingsRate > 0.05) score += 8;
  else if (savingsRate > 0) score += 4;

  const totalDebt = (profile.debts || []).reduce((s, d) => s + (d.balance || 0), 0);
  const debtToIncome = totalDebt / Math.max(profile.monthly_income * 12, 1);
  if (totalDebt === 0) score += 15;
  else if (debtToIncome < 0.5) score += 10;
  else if (debtToIncome < 1.0) score += 5;
  else score += 2;

  const streak = profile.current_streak || 0;
  if (streak >= 30) score += 10;
  else if (streak >= 14) score += 7;
  else if (streak >= 7) score += 4;
  else if (streak >= 3) score += 2;

  return Math.min(100, Math.max(0, score));
}

function calculateSpendingVelocity(profile) {
  const balance = profile.balance;
  if (!balance || !balance.discretionary) return null;

  const totalDays = 30;
  const daysLeft = balance.days_to_payday;
  const daysElapsed = totalDays - daysLeft;
  if (daysElapsed <= 0) return null;

  const actualDailyRate = balance.spent_this_cycle / daysElapsed;
  const safeDailyRate = balance.discretionary / totalDays;
  const velocityRatio = actualDailyRate / Math.max(safeDailyRate, 1);
  const daysUntilEmpty = balance.remaining / Math.max(actualDailyRate, 1);

  return {
    actualDailyRate: Math.round(actualDailyRate),
    safeDailyRate: Math.round(safeDailyRate),
    velocityRatio: Math.round(velocityRatio * 100) / 100,
    daysUntilEmpty: Math.round(daysUntilEmpty),
    daysLeft,
    isOverpacing: velocityRatio > 1.1,
    willRunShort: daysUntilEmpty < daysLeft,
    shortfallDays: daysLeft - Math.round(daysUntilEmpty),
  };
}

const MONEY_TIPS = [
  'The 50/30/20 rule works for any income. 50 on needs, 30 on wants, 20 on savings.',
  'Before any purchase over R200, wait 24 hours. Most impulse buys disappear overnight.',
  'Small subscriptions add up to thousands a year. Cancel one today.',
  'Cooking at home twice more each week saves most people R800 a month.',
  'An emergency fund of just R1000 changes everything. Start there first.',
  'Paying R100 extra on any debt cuts years off the repayment time.',
  'Track your spending for one week. Most people are shocked by what they find.',
];

function getWednesdayTip() {
  const week = Math.floor(Date.now() / (7 * 24 * 60 * 60 * 1000));
  return MONEY_TIPS[week % MONEY_TIPS.length];
}

module.exports = {
  generateCoachReply,
  generateProactiveMessage,
  calculateHealthScore,
  calculateSpendingVelocity,
  getWednesdayTip,
  SYSTEM_PROMPT,
};