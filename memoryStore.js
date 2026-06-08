const crypto = require('crypto');

const store = {
  users: new Map(),
  transactions: [],
  debts: [],
  goals: [],
};

function newId() {
  return crypto.randomUUID();
}

function normalizePhone(from) {
  return from.replace('whatsapp:', '').trim();
}

function getUserByPhone(phone) {
  return store.users.get(phone) || null;
}

function createUser(phone) {
  const user = {
    id: newId(),
    phone,
    name: null,
    monthly_income: null,
    payday_day: null,
    fixed_expenses: [],
    plan: 'free',
    premium_until: null,
    onboarding_state: 'awaiting_name',
    daily_messages_enabled: true,
    last_active_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  store.users.set(phone, user);
  return user;
}

function getOrCreateUser(phone) {
  let user = getUserByPhone(phone);
  if (!user) user = createUser(phone);
  return user;
}

function updateUser(phone, updates) {
  const user = getUserByPhone(phone);
  if (!user) return null;
  Object.assign(user, updates, { updated_at: new Date().toISOString() });
  store.users.set(phone, user);
  return user;
}

function touchActivity(phone) {
  return updateUser(phone, { last_active_at: new Date().toISOString() });
}

function isPremium(user) {
  if (user.plan !== 'premium') return false;
  if (!user.premium_until) return true;
  return new Date(user.premium_until) > new Date();
}

function activatePremium(phone) {
  const until = new Date();
  until.setDate(until.getDate() + 30);
  return updateUser(phone, {
    plan: 'premium',
    premium_until: until.toISOString(),
  });
}

/** Dev-only: temporary premium for testing (24 hours). */
function activateTestPremium(phone) {
  const until = new Date();
  until.setHours(until.getHours() + 24);
  return updateUser(phone, {
    plan: 'premium',
    premium_until: until.toISOString(),
    test_premium: true,
  });
}

function getCycleTransactions(userId, cycleStart) {
  return store.transactions
    .filter(
      (t) =>
        t.user_id === userId && new Date(t.created_at) >= new Date(cycleStart)
    )
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
}

function logTransaction(userId, amount, description = 'Spend') {
  const tx = {
    id: newId(),
    user_id: userId,
    amount: Math.abs(Number(amount)),
    description,
    created_at: new Date().toISOString(),
  };
  store.transactions.push(tx);
  return tx;
}

function getDebts(userId) {
  return store.debts
    .filter((d) => d.user_id === userId)
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
}

function addDebt(userId, name, balance, interestRate = 0) {
  const debt = {
    id: newId(),
    user_id: userId,
    name,
    balance: Number(balance),
    interest_rate: Number(interestRate),
    created_at: new Date().toISOString(),
  };
  store.debts.push(debt);
  return debt;
}

function getGoals(userId) {
  return store.goals
    .filter((g) => g.user_id === userId)
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
}

function addGoal(userId, name, targetAmount) {
  const goal = {
    id: newId(),
    user_id: userId,
    name,
    target_amount: Number(targetAmount),
    current_amount: 0,
    created_at: new Date().toISOString(),
  };
  store.goals.push(goal);
  return goal;
}

function addGoalContribution(userId, goalName, amount) {
  const goal = getGoals(userId).find(
    (g) => g.name.toLowerCase() === goalName.toLowerCase()
  );
  if (!goal) return null;
  goal.current_amount = (Number(goal.current_amount) || 0) + Number(amount);
  return goal;
}

function getAllActiveUsers() {
  return [...store.users.values()].filter(
    (u) => u.onboarding_state === 'complete'
  );
}

function getUsersForRenewalReminder() {
  const threeDaysFromNow = new Date();
  threeDaysFromNow.setDate(threeDaysFromNow.getDate() + 3);
  const start = new Date(threeDaysFromNow);
  start.setHours(0, 0, 0, 0);
  const end = new Date(threeDaysFromNow);
  end.setHours(23, 59, 59, 999);

  return [...store.users.values()].filter((u) => {
    if (u.plan !== 'premium' || !u.premium_until) return false;
    const until = new Date(u.premium_until);
    return until >= start && until <= end;
  });
}

module.exports = {
  store,
  normalizePhone,
  getUserByPhone,
  createUser,
  getOrCreateUser,
  updateUser,
  touchActivity,
  isPremium,
  activatePremium,
  activateTestPremium,
  getCycleTransactions,
  logTransaction,
  getDebts,
  addDebt,
  getGoals,
  addGoal,
  addGoalContribution,
  getAllActiveUsers,
  getUsersForRenewalReminder,
};
