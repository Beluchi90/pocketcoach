const {
  calculateBalance,
  getCycleStart,
  canAfford,
} = require('./budgetCalculator');

const {
  calculateHealthScore,
  calculateSpendingVelocity,
} = require('./claude');

/**
 * Build a complete user profile for Claude.
 * This is the intelligence layer — the richer this is,
 * the smarter every Claude response becomes.
 */
async function buildUserProfile(db, user) {
  const cycleStart = getCycleStart(user.payday_day);
  const transactions = await db.getCycleTransactions(user.id, cycleStart);
  const balance = calculateBalance(user, transactions);
  const debts = await db.getDebts(user.id);
  const goals = await db.getGoals(user.id);

  // Build spending insights — patterns Claude can reference
  const spendingInsights = buildSpendingInsights(transactions, balance);

  const profile = {
    name: user.name,
    monthly_income: Number(user.monthly_income) || 0,
    payday_day: user.payday_day,
    fixed_expenses: user.fixed_expenses || [],
    plan: user.plan,
    is_premium: db.isPremium(user),
    current_streak: user.current_streak || 0,
    longest_streak: user.longest_streak || 0,
    health_score: user.health_score || 0,
    balance: {
      remaining: balance.remaining,
      spent_this_cycle: balance.spent,
      discretionary: balance.discretionary,
      days_to_payday: balance.daysLeft,
      safe_to_spend_today: balance.safeToday,
    },
    debts: debts.map((d) => ({
      name: d.name,
      balance: Number(d.balance),
      interest_rate: Number(d.interest_rate),
      monthly_interest: Math.round((Number(d.balance) * (Number(d.interest_rate) / 100)) / 12),
    })),
    goals: goals.map((g) => ({
      name: g.name,
      target: Number(g.target_amount),
      saved: Number(g.current_amount),
      percent: Math.round((Number(g.current_amount) / Math.max(Number(g.target_amount), 1)) * 100),
    })),
    recent_transactions: transactions.slice(0, 8).map((t) => ({
      amount: Number(t.amount),
      description: t.description,
      date: t.created_at,
    })),
    spending_insights: spendingInsights,
  };

  // Calculate and attach velocity
  const velocity = calculateSpendingVelocity(profile);
  if (velocity) {
    profile.spending_velocity = velocity;
  }

  // Calculate health score
  const healthScore = calculateHealthScore(profile);
  profile.health_score = healthScore;

  return profile;
}

/**
 * Build spending insights from transaction history.
 * These become the "memory" Claude uses to give personalised responses.
 */
function buildSpendingInsights(transactions, balance) {
  if (!transactions || transactions.length === 0) {
    return null;
  }

  const insights = {};

  // Total spend this cycle
  insights.total_spent = balance.spent;

  // Category breakdown
  const categories = {};
  transactions.forEach((t) => {
    const cat = categoriseSpend(t.description);
    categories[cat] = (categories[cat] || 0) + Number(t.amount);
  });
  insights.categories = categories;

  // Top spending category
  const topCat = Object.entries(categories).sort((a, b) => b[1] - a[1])[0];
  if (topCat) {
    insights.top_category = { name: topCat[0], amount: topCat[1] };
  }

  // Biggest single spend
  const biggest = transactions.reduce((max, t) =>
    Number(t.amount) > Number(max.amount) ? t : max, transactions[0]
  );
  if (biggest) {
    insights.biggest_spend = { description: biggest.description, amount: Number(biggest.amount) };
  }

  // Number of transactions
  insights.transaction_count = transactions.length;

  // Average daily spend so far this cycle
  const daysElapsed = 30 - balance.daysLeft;
  if (daysElapsed > 0) {
    insights.average_daily_spend = Math.round(balance.spent / daysElapsed);
  }

  return insights;
}

/**
 * Simple spending categorisation from description
 */
function categoriseSpend(description) {
  if (!description) return 'other';
  const d = description.toLowerCase();

  if (/food|eat|lunch|dinner|breakfast|kfc|mcdonalds|restaurant|takeaway|takeout|grocery|groceries|woolworths|checkers|shoprite|pick n pay|spar/.test(d)) return 'food';
  if (/taxi|uber|bolt|transport|bus|train|petrol|fuel|parking/.test(d)) return 'transport';
  if (/airtime|data|cell|phone|vodacom|mtn|telkom|cell c/.test(d)) return 'airtime';
  if (/rent|bond|mortgage|housing|flat/.test(d)) return 'housing';
  if (/netflix|dstv|showmax|spotify|apple|subscription/.test(d)) return 'subscriptions';
  if (/drink|beer|wine|alcohol|bar|club/.test(d)) return 'entertainment';
  if (/clothes|shoes|shopping|fashion/.test(d)) return 'clothing';
  if (/medical|pharmacy|doctor|clinic|hospital/.test(d)) return 'medical';

  return 'other';
}

module.exports = { buildUserProfile, canAfford, categoriseSpend };