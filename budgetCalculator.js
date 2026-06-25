/**
 * Budget and balance calculations for PocketCoach users.
 */

function daysUntilPayday(paydayDay, fromDate = new Date()) {
  const today = new Date(fromDate);
  today.setHours(0, 0, 0, 0);

  const year = today.getFullYear();
  const month = today.getMonth();
  let payday = new Date(year, month, paydayDay);
  payday.setHours(0, 0, 0, 0);

  if (payday <= today) {
    payday = new Date(year, month + 1, paydayDay);
    payday.setHours(0, 0, 0, 0);
  }

  const diffMs = payday - today;
  return Math.max(1, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
}

function getCycleStart(paydayDay, fromDate = new Date()) {
  const today = new Date(fromDate);
  today.setHours(0, 0, 0, 0);

  let start = new Date(today.getFullYear(), today.getMonth(), paydayDay);
  start.setHours(0, 0, 0, 0);

  if (start > today) {
    start = new Date(today.getFullYear(), today.getMonth() - 1, paydayDay);
    start.setHours(0, 0, 0, 0);
  }

  return start;
}

function sumFixedExpenses(fixedExpenses) {
  if (!Array.isArray(fixedExpenses)) return 0;
  return fixedExpenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
}

function discretionaryIncome(monthlyIncome, fixedExpenses) {
  const income = Number(monthlyIncome) || 0;
  return Math.max(0, income - sumFixedExpenses(fixedExpenses));
}

function totalSpent(transactions) {
  if (!Array.isArray(transactions)) return 0;
  return transactions.reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
}

function calculateBalance(user, transactions, fromDate = new Date()) {
  const discretionary = discretionaryIncome(user.monthly_income, user.fixed_expenses);
  const cycleStart = getCycleStart(user.payday_day, fromDate);
  const cycleTx = (transactions || []).filter((t) => new Date(t.created_at) >= cycleStart);
  const spent = totalSpent(cycleTx);
  const remaining = Math.max(0, discretionary - spent);
  const daysLeft = daysUntilPayday(user.payday_day, fromDate);
  const safeToday = Math.floor(remaining / daysLeft);

  return {
    discretionary,
    spent,
    remaining,
    daysLeft,
    safeToday,
    cycleStart,
  };
}

function formatBudgetBreakdown(user) {
  const income = Number(user.monthly_income) || 0;
  const fixed = sumFixedExpenses(user.fixed_expenses);
  const discretionary = Math.max(0, income - fixed);
  const daysLeft = daysUntilPayday(user.payday_day);

  let text = `📊 *Your Budget*\n\n`;
  text += `Income: R${income.toLocaleString('en-ZA')}\n`;
  text += `Fixed costs: R${fixed.toLocaleString('en-ZA')}\n`;

  if (Array.isArray(user.fixed_expenses)) {
    user.fixed_expenses.forEach((e) => {
      text += `  • ${e.name}: R${Number(e.amount).toLocaleString('en-ZA')}\n`;
    });
  }

  text += `\nLeft to spend: R${discretionary.toLocaleString('en-ZA')}\n`;
  text += `Days to payday: ${daysLeft}\n`;
  return text;
}

function formatBalanceMessage(user, balance) {
  const name = user.name || 'friend';
  return (
    `Hey ${name}! 💰\n\n` +
    `R${balance.remaining.toLocaleString('en-ZA')} left for ${balance.daysLeft} days.\n` +
    `Safe to spend today: R${balance.safeToday.toLocaleString('en-ZA')}\n` +
    `Payday in ${balance.daysLeft} day${balance.daysLeft === 1 ? '' : 's'}.`
  );
}

function formatDailyMorning(user, balance, transactions = []) {
  const name = user.name || 'there';
  const score = calculateDailyScore(balance);
  const velocity = spendingVelocity(transactions, balance.safeToday);

  let scoreEmoji = '🟢';
  if (score < 50) scoreEmoji = '🔴';
  else if (score < 75) scoreEmoji = '🟡';

  let msg =
    `Morning ${name}! ☀️\n` +
    `R${balance.remaining.toLocaleString('en-ZA')} left for ${balance.daysLeft} days.\n` +
    `Safe to spend today: R${balance.safeToday.toLocaleString('en-ZA')}\n` +
    `Daily score: ${score}/100 ${scoreEmoji}`;

  if (velocity.overBudget) {
    msg += `\n\nHeads up — you already spent R${velocity.todaySpend.toLocaleString('en-ZA')} today vs your R${balance.safeToday.toLocaleString('en-ZA')} daily limit. Take it easy today 🙏`;
  }

  return msg;
}

function canAfford(user, balance, amount) {
  const cost = Number(amount) || 0;
  const after = balance.remaining - cost;
  const safeAfter = balance.daysLeft > 0 ? Math.floor(after / balance.daysLeft) : 0;

  return {
    cost,
    canAfford: cost <= balance.remaining,
    remainingAfter: Math.max(0, after),
    safePerDayAfter: Math.max(0, safeAfter),
  };
}

function formatAffordability(item, result, balance) {
  if (result.canAfford) {
    return (
      `Sharp! You *can* afford ${item} (R${result.cost.toLocaleString('en-ZA')}). ✅\n` +
      `You'd have R${result.remainingAfter.toLocaleString('en-ZA')} left.\n` +
      `Safe daily spend after: R${result.safePerDayAfter.toLocaleString('en-ZA')}`
    );
  }
  return (
    `Eish, ${item} at R${result.cost.toLocaleString('en-ZA')} might stretch you. 😅\n` +
    `You only have R${balance.remaining.toLocaleString('en-ZA')} left for ${balance.daysLeft} days.\n` +
    `Maybe wait till payday or find a cheaper option?`
  );
}

function debtSummary(debts) {
  if (!debts?.length) {
    return `No debts tracked yet.\nReply with: DEBT ADD [name] [balance] [interest%]`;
  }

  let text = `💳 *Debt Summary*\n\n`;
  let total = 0;

  debts.forEach((d) => {
    const bal = Number(d.balance) || 0;
    const rate = Number(d.interest_rate) || 0;
    const monthlyInterest = (bal * (rate / 100)) / 12;
    total += bal;
    text += `*${d.name}*\n`;
    text += `  Balance: R${bal.toLocaleString('en-ZA')}\n`;
    text += `  Interest: ${rate}% p.a.\n`;
    text += `  ~R${monthlyInterest.toFixed(2)}/month interest\n\n`;
  });

  text += `Total owed: R${total.toLocaleString('en-ZA')}`;
  return text;
}

function goalProgress(goals) {
  if (!goals?.length) {
    return `No savings goals yet.\nReply: GOAL ADD [name] [target amount]`;
  }

  let text = `🎯 *Savings Goals*\n\n`;
  goals.forEach((g) => {
    const target = Number(g.target_amount) || 1;
    const current = Number(g.current_amount) || 0;
    const pct = Math.min(100, Math.round((current / target) * 100));
    const bar = '█'.repeat(Math.floor(pct / 10)) + '░'.repeat(10 - Math.floor(pct / 10));
    text += `*${g.name}*\n`;
    text += `${bar} ${pct}%\n`;
    text += `R${current.toLocaleString('en-ZA')} / R${target.toLocaleString('en-ZA')}\n\n`;
  });
  return text.trim();
}

function monthlyProgressReport(user, balance, transactions) {
  const spent = balance.spent;
  const discretionary = balance.discretionary;
  const saved = Math.max(0, discretionary - spent);
  const pct = discretionary > 0 ? Math.round((spent / discretionary) * 100) : 0;

  return (
    `📈 *Payday Report — ${user.name || 'you'}*\n\n` +
    `This cycle you spent R${spent.toLocaleString('en-ZA')} of R${discretionary.toLocaleString('en-ZA')} (${pct}%).\n` +
    `${saved > 0 ? `Lekker! You kept R${saved.toLocaleString('en-ZA')} — well done! 🎉` : `Next month we tighten up — you've got this! 💪`}\n\n` +
    `New cycle starts today. Safe spend today: R${balance.safeToday.toLocaleString('en-ZA')}`
  );
}

/**
 * Daily score 0–100 based on how well the user is pacing their spending.
 * 100 = on budget or under. Drops as overspending grows.
 */
function calculateDailyScore(balance) {
  const { discretionary, spent, daysLeft } = balance;
  if (discretionary <= 0) return 50;

  const totalDays = daysLeft + Math.round((spent / discretionary) * daysLeft) || daysLeft;
  const daysElapsed = Math.max(1, totalDays - daysLeft);
  const expectedSpend = (discretionary / totalDays) * daysElapsed;

  if (expectedSpend <= 0) return 100;

  const ratio = spent / expectedSpend;
  const score = Math.round(100 / ratio);
  return Math.min(100, Math.max(0, score));
}

/**
 * How much was spent today vs the safe daily amount.
 */
function spendingVelocity(transactions, safeToday, fromDate = new Date()) {
  const today = new Date(fromDate);
  today.setHours(0, 0, 0, 0);

  const todaySpend = (transactions || [])
    .filter((t) => {
      const d = new Date(t.created_at);
      d.setHours(0, 0, 0, 0);
      return d.getTime() === today.getTime();
    })
    .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);

  return { todaySpend, safeToday, overBudget: todaySpend > safeToday };
}

function salaryCountdownMessage(user, daysLeft) {
  return (
    `⏳ Payday countdown for ${user.name || 'you'}!\n\n` +
    `${daysLeft} days to go — hang in there!\n` +
    `Stay sharp with spending till the money lands. 💰`
  );
}

module.exports = {
  daysUntilPayday,
  getCycleStart,
  sumFixedExpenses,
  discretionaryIncome,
  totalSpent,
  calculateBalance,
  formatBudgetBreakdown,
  formatBalanceMessage,
  formatDailyMorning,
  canAfford,
  formatAffordability,
  debtSummary,
  goalProgress,
  monthlyProgressReport,
  salaryCountdownMessage,
  calculateDailyScore,
  spendingVelocity,
};
