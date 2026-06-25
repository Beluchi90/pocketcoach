const { sumFixedExpenses } = require('./budgetCalculator');

const EXPENSE_EMOJI = {
  rent: '🏠',
  housing: '🏠',
  bond: '🏠',
  mortgage: '🏠',
  transport: '🚌',
  taxi: '🚌',
  uber: '🚗',
  petrol: '⛽',
  fuel: '⛽',
  airtime: '📱',
  data: '📱',
  wifi: '📶',
  internet: '📶',
  electricity: '💡',
  water: '💧',
  food: '🍽️',
  groceries: '🛒',
  insurance: '🛡️',
  school: '🎓',
  fees: '🎓',
  dstv: '📺',
  netflix: '📺',
  gym: '💪',
  medical: '🏥',
  savings: '💰',
  investment: '📈',
};

function formatR(amount) {
  return `R${Number(amount).toLocaleString('en-ZA')}`;
}

function expenseEmoji(name) {
  const key = (name || '').toLowerCase();
  for (const [word, emoji] of Object.entries(EXPENSE_EMOJI)) {
    if (key.includes(word)) return emoji;
  }
  return '📌';
}

function isGreeting(text) {
  const t = text.trim().toLowerCase();
  return /^(hi|hello|hey|howzit|heita|molo|hola|awe|yo)\b[!.,\s]*$/i.test(t) ||
    /^(hi|hello|hey)\s+there\b/i.test(t);
}

function extractNameFromText(text) {
  const patterns = [
    /(?:i'?m|my name is|call me|this is)\s+([a-zA-Z'-]+)/i,
    /^([a-zA-Z'-]{2,})$/i,
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m && m[1] && !isGreeting(m[1])) return m[1].replace(/[^a-zA-Z'-]/g, '');
  }
  const first = text.split(/\s+/)[0].replace(/[^a-zA-Z'-]/g, '');
  if (first && first.length >= 2 && !isGreeting(first)) return first;
  return null;
}

function greetingMessage() {
  return (
    `Welcome to PocketCoach 👋\n` +
    `Your personal money coach on WhatsApp.\n` +
    `Takes 2 minutes to set up. What's your name?`
  );
}

function afterNameMessage(name) {
  return (
    `Great to meet you ${name}! 💪\n` +
    `What is your monthly income after tax?\n` +
    `Just send the number, e.g. 8500`
  );
}

function afterIncomeMessage(name, income) {
  return (
    `Got it ${name}, ${formatR(income)} a month.\n` +
    `Which day of the month does your salary arrive? e.g. 25`
  );
}

function incomeRetryMessage(name) {
  return (
    `Just send your monthly income as a number, ${name || 'friend'} 😊\n` +
    `For example: 8500`
  );
}

function afterPaydayMessage() {
  return (
    `Perfect! Now list your fixed monthly expenses.\n` +
    `Send them like this:\n` +
    `Rent 3000\n` +
    `Transport 800\n` +
    `Airtime 200`
  );
}

function paydayRetryMessage() {
  return `Which day does your salary arrive? Just send the number, e.g. 25`;
}

function expensesRetryMessage() {
  return (
    `Almost there! Send your fixed costs with amounts:\n` +
    `Rent 3000\n` +
    `Transport 800\n` +
    `Airtime 200`
  );
}

function formatMaliReveal(user, balance) {
  const name = user.name || 'friend';
  const income = Number(user.monthly_income) || 0;
  const fixed = sumFixedExpenses(user.fixed_expenses);
  const left = Math.max(0, income - fixed);
  const days = balance.daysLeft;
  const safePerDay = balance.safeToday;
  const expenses = user.fixed_expenses || [];

  let lines = `Here is your financial picture ${name} 💰\n\n`;
  lines += `💵 Income:        ${formatR(income)}\n`;

  expenses.forEach((e) => {
    const emoji = expenseEmoji(e.name);
    const label = e.name.padEnd(12, ' ').slice(0, 12);
    lines += `${emoji} ${label} ${formatR(e.amount)}\n`;
  });

  lines += `─────────────────\n`;
  lines += `✅ Left to spend: ${formatR(left)}\n`;
  lines += `📅 Days to payday: ${days} days\n`;
  lines += `💡 Safe per day:  ${formatR(safePerDay)}\n`;

  const tightRatio = income > 0 ? left / income : 0;
  if (left <= 0 || tightRatio < 0.1) {
    lines += `\nIt is tight this month but we will work through it together! 💪`;
  } else if (tightRatio < 0.25) {
    lines += `\nNot much room but it is manageable. Stay focused! 🤝`;
  } else {
    lines += `\nYou have breathing room this month. Well done! 🎉`;
  }

  lines +=
    `\n\nWant your full debt plan and daily tracking?\n` +
    `Upgrade to Premium for R39/month 🚀\n` +
    `Reply UPGRADE to see what you get`;

  return lines;
}

function upgradeMessage(link) {
  return (
    `*PocketCoach Premium* — R39/month 🚀\n\n` +
    `✅ "Can I afford it?" checks\n` +
    `✅ Debt tracker with interest calculator\n` +
    `✅ Savings goals tracker\n` +
    `✅ Daily money coaching\n` +
    `✅ Monthly progress report\n\n` +
    `Pay here: ${link}\n` +
    `Reply PAID once done!`
  );
}

function helpMessage(isPremiumUser = false) {
  let text =
    `Here is what you can do 👇\n\n` +
    `BALANCE — see what is left till payday\n` +
    `SPENT 50 — log a spend\n` +
    `BUDGET — see your full picture\n` +
    `UPGRADE — go Premium for R39/month\n` +
    `STOP — pause daily messages`;

  if (isPremiumUser) {
    text +=
      `\n\n*Premium* 🔓\n` +
      `AFFORD KFC 120 — can you afford it?\n` +
      `DEBT — your debt summary\n` +
      `GOAL — your savings goals`;
  }

  text += `\n\nOr just type what you spent: "taxi 25" or "spent 50" 💬`;
  return text;
}

function testPremiumMessage(name, untilIso) {
  const until = new Date(untilIso);
  const hours = Math.round((until - new Date()) / (1000 * 60 * 60));
  return (
    `🔓 *Test mode ON* — Premium unlocked!\n\n` +
    `You have ${hours} hours to test everything ${name || 'friend'}.\n\n` +
    `Try:\n` +
    `AFFORD KFC 120\n` +
    `DEBT ADD Capitec 5000 18\n` +
    `GOAL ADD Holiday 10000\n\n` +
    `Type HELP for the full list 👊`
  );
}

function requirePremiumMessage(link) {
  return (
    `That feature is Premium only 🔒\n\n` +
    `To test it now, type TESTPREMIUM\n` +
    `To upgrade: ${link}\n` +
    `Reply UPGRADE to see everything included.`
  );
}

function balanceMessage(user, balance) {
  const name = user.name || 'friend';
  return (
    `Quick update ${name} 💰\n\n` +
    `${formatR(balance.remaining)} left until payday\n` +
    `${balance.daysLeft} days to go. Safe to spend today: ${formatR(balance.safeToday)}`
  );
}

function budgetRecapMessage(user, balance) {
  return formatMaliReveal(user, balance);
}

function spentLoggedMessage(amount, desc, balance) {
  return (
    `Logged ${formatR(amount)} on ${desc} ✅\n` +
    `${formatR(balance.remaining)} remaining. Safe today: ${formatR(balance.safeToday)}`
  );
}

function spentAskAmountMessage() {
  return `How much was it? Try: SPENT 50 or just type "taxi 25" 👍`;
}

function naturalSpendMessage(amount, desc, balance) {
  return (
    `Logged ${formatR(amount)} for ${desc} 📝\n` +
    `${formatR(balance.remaining)} left. Safe today: ${formatR(balance.safeToday)}`
  );
}

function stopMessage() {
  return `Daily messages paused 😴\nType START whenever you want them back.`;
}

function startMessage() {
  return `Welcome back! ☀️\nYou will get your daily update at 8am.`;
}

function eveningCheckInMessage(user, balance) {
  const name = user.name || 'friend';
  return (
    `Evening ${name} 🌙\n` +
    `${balance.daysLeft} day${balance.daysLeft === 1 ? '' : 's'} to payday. R${balance.remaining.toLocaleString('en-ZA')} left.\n` +
    `Log anything you spent today — just type it, e.g. "lunch 45" 💬`
  );
}

function fallbackMessage(step) {
  if (step && step !== 'complete') {
    return `Something went wrong on my end. Please send that again!`;
  }
  return `Something went wrong. Try BALANCE or HELP and I will sort it out.`;
}

function casualReply(user, balance) {
  const name = user.name || 'friend';
  const hints = [
    `Here for you ${name}! Try BALANCE to see where things stand.`,
    `Type BALANCE for a quick update ${name}, or log a spend like "taxi 25"`,
    `All good ${name}. Log spends like "spent 50" and I will keep track.`,
  ];
  return hints[Math.floor(Math.random() * hints.length)];
}

module.exports = {
  isGreeting,
  extractNameFromText,
  greetingMessage,
  afterNameMessage,
  afterIncomeMessage,
  incomeRetryMessage,
  afterPaydayMessage,
  paydayRetryMessage,
  expensesRetryMessage,
  formatMaliReveal,
  upgradeMessage,
  helpMessage,
  testPremiumMessage,
  requirePremiumMessage,
  balanceMessage,
  budgetRecapMessage,
  spentLoggedMessage,
  spentAskAmountMessage,
  naturalSpendMessage,
  stopMessage,
  startMessage,
  fallbackMessage,
  casualReply,
  eveningCheckInMessage,
  formatR,
};