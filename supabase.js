/**
 * PocketCoach — Storage Layer
 * Supabase primary with in-memory fallback.
 * Now includes conversation memory and analytics.
 */

const memory = require('./memoryStore');
const {
  getSupabaseConfig,
  validateSupabaseUrl,
  createSupabaseClient,
} = require('./supabaseConnect');

let supabase = null;
let useMemory = false;
let probeDone = false;

// In-memory conversation store for fallback
const memoryConversations = new Map();
const memoryAnalytics = [];

function initClient() {
  const { url, key } = getSupabaseConfig();
  const urlCheck = validateSupabaseUrl(url);
  if (!urlCheck.valid || !key) return null;
  try {
    return createSupabaseClient(url, key);
  } catch (err) {
    console.warn('[storage] Could not create Supabase client:', err.message);
    return null;
  }
}

supabase = initClient();

function isConnectionError(err) {
  if (!err) return false;
  const msg = String(err.message || err).toLowerCase();
  const code = err.code || err.cause?.code;
  return (
    code === 'ENOTFOUND' ||
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    code === 'EAI_AGAIN' ||
    msg.includes('fetch failed') ||
    msg.includes('enotfound') ||
    msg.includes('network') ||
    msg.includes('getaddrinfo') ||
    msg.includes('socket hang up')
  );
}

function setSupabaseReady() {
  useMemory = false;
  probeDone = true;
  if (!supabase) supabase = initClient();
}

function switchToMemory(reason) {
  if (!useMemory) {
    useMemory = true;
    console.warn(`[storage] Using in-memory storage (${reason})`);
  }
}

async function runStorage(label, supabaseOp, memoryOp) {
  if (useMemory) return memoryOp();
  if (!supabase) {
    switchToMemory('Supabase not configured');
    return memoryOp();
  }
  try {
    return await supabaseOp();
  } catch (err) {
    if (isConnectionError(err)) {
      switchToMemory(err.message);
      return memoryOp();
    }
    console.error(`[storage] ${label} failed:`, err.message);
    throw err;
  }
}

function handleResult(label, { data, error }, memoryOp) {
  if (error) {
    if (isConnectionError(error)) {
      switchToMemory(error.message);
      return memoryOp();
    }
    console.error(`[storage] ${label}:`, error.message);
    switchToMemory(error.message);
    return memoryOp();
  }
  return data;
}

async function probeSupabase() {
  if (probeDone || useMemory || !supabase) {
    probeDone = true;
    return !useMemory;
  }
  probeDone = true;
  try {
    const { error } = await supabase.from('users').select('id').limit(1);
    if (error && isConnectionError(error)) {
      switchToMemory(error.message);
      return false;
    }
    return !useMemory;
  } catch (err) {
    if (isConnectionError(err)) switchToMemory(err.message);
    return false;
  }
}

// ============================================================
// CORE USER FUNCTIONS
// ============================================================

function normalizePhone(from) {
  return memory.normalizePhone(from);
}

function isPremium(user) {
  return memory.isPremium(user);
}

function getConversationStep(user) {
  return user?.onboarding_state || 'awaiting_name';
}

async function getUserByPhone(phone) {
  await probeSupabase();
  return runStorage(
    'getUserByPhone',
    async () => {
      const { data, error } = await supabase
        .from('users')
        .select('*')
        .eq('phone', phone)
        .maybeSingle();
      return handleResult('getUserByPhone', { data, error }, () =>
        memory.getUserByPhone(phone)
      );
    },
    () => memory.getUserByPhone(phone)
  );
}

async function createUser(phone) {
  return runStorage(
    'createUser',
    async () => {
      const { data, error } = await supabase
        .from('users')
        .insert({
          phone,
          onboarding_state: 'awaiting_name',
          plan: 'free',
          daily_messages_enabled: true,
          current_streak: 0,
          longest_streak: 0,
          health_score: 0,
          total_messages: 0,
          total_spends_logged: 0,
        })
        .select()
        .single();
      return handleResult('createUser', { data, error }, () =>
        memory.createUser(phone)
      );
    },
    () => memory.createUser(phone)
  );
}

async function getOrCreateUser(phone) {
  let user = await getUserByPhone(phone);
  if (!user) user = await createUser(phone);
  return user;
}

async function updateUser(phone, updates) {
  return runStorage(
    'updateUser',
    async () => {
      const { data, error } = await supabase
        .from('users')
        .update({ ...updates, updated_at: new Date().toISOString() })
        .eq('phone', phone)
        .select()
        .single();
      return handleResult('updateUser', { data, error }, () =>
        memory.updateUser(phone, updates)
      );
    },
    () => memory.updateUser(phone, updates)
  );
}

async function touchActivity(phone) {
  const user = await getUserByPhone(phone);
  if (!user) return getOrCreateUser(phone);
  return updateUser(phone, {
    last_active_at: new Date().toISOString(),
    total_messages: (user.total_messages || 0) + 1,
  });
}

async function setConversationStep(phone, step) {
  return updateUser(phone, { onboarding_state: step });
}

async function activatePremium(phone) {
  const until = new Date();
  until.setDate(until.getDate() + 30);
  return updateUser(phone, {
    plan: 'premium',
    premium_until: until.toISOString(),
  });
}

async function activateTestPremium(phone) {
  const until = new Date();
  until.setHours(until.getHours() + 24);
  return updateUser(phone, {
    plan: 'premium',
    premium_until: until.toISOString(),
  });
}

// ============================================================
// CONVERSATION MEMORY — The most important new feature
// ============================================================

/**
 * Save a message to conversation history
 */
async function saveConversationMessage(userId, phone, role, content, intent = null) {
  return runStorage(
    'saveConversationMessage',
    async () => {
      const { data, error } = await supabase
        .from('conversations')
        .insert({
          user_id: userId,
          phone,
          role,
          content: content.slice(0, 2000), // Safety limit
          intent,
        })
        .select()
        .single();
      return handleResult('saveConversationMessage', { data, error }, () => {
        // Memory fallback
        if (!memoryConversations.has(phone)) {
          memoryConversations.set(phone, []);
        }
        const msgs = memoryConversations.get(phone);
        msgs.push({ role, content, intent, created_at: new Date().toISOString() });
        return { role, content };
      });
    },
    () => {
      if (!memoryConversations.has(phone)) {
        memoryConversations.set(phone, []);
      }
      const msgs = memoryConversations.get(phone);
      msgs.push({ role, content, intent, created_at: new Date().toISOString() });
      return { role, content };
    }
  );
}

/**
 * Get recent conversation history for Claude context
 * Returns last N exchanges (user + assistant pairs)
 */
async function getConversationHistory(userId, phone, limit = 10) {
  return runStorage(
    'getConversationHistory',
    async () => {
      const { data, error } = await supabase
        .from('conversations')
        .select('role, content, intent, created_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(limit * 2); // Get pairs

      if (error) {
        return handleResult('getConversationHistory', { data: null, error }, () =>
          (memoryConversations.get(phone) || []).slice(-limit * 2).reverse()
        );
      }

      // Return in chronological order for Claude
      return (data || []).reverse();
    },
    () => {
      const msgs = memoryConversations.get(phone) || [];
      return msgs.slice(-limit * 2);
    }
  );
}

/**
 * Clear conversation history (e.g. on fresh start)
 */
async function clearConversationHistory(userId, phone) {
  return runStorage(
    'clearConversationHistory',
    async () => {
      await supabase
        .from('conversations')
        .delete()
        .eq('user_id', userId);
      return true;
    },
    () => {
      memoryConversations.delete(phone);
      return true;
    }
  );
}

// ============================================================
// STREAK SYSTEM
// ============================================================

async function updateStreak(phone, user) {
  const today = new Date().toISOString().split('T')[0];
  const lastDate = user.last_streak_date;

  let newStreak = user.current_streak || 0;
  let longestStreak = user.longest_streak || 0;

  if (!lastDate) {
    // First activity
    newStreak = 1;
  } else if (lastDate === today) {
    // Already logged today — no change
    return user;
  } else {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = yesterday.toISOString().split('T')[0];

    if (lastDate === yesterdayStr) {
      // Consecutive day
      newStreak = newStreak + 1;
    } else {
      // Streak broken
      newStreak = 1;
    }
  }

  longestStreak = Math.max(longestStreak, newStreak);

  return updateUser(phone, {
    current_streak: newStreak,
    longest_streak: longestStreak,
    last_streak_date: today,
  });
}

async function updateHealthScore(phone, score) {
  const today = new Date().toISOString().split('T')[0];
  return updateUser(phone, {
    health_score: score,
    last_health_score_date: today,
  });
}

// ============================================================
// TRANSACTIONS
// ============================================================

async function getCycleTransactions(userId, cycleStart) {
  return runStorage(
    'getCycleTransactions',
    async () => {
      const { data, error } = await supabase
        .from('transactions')
        .select('*')
        .eq('user_id', userId)
        .gte('created_at', cycleStart.toISOString())
        .order('created_at', { ascending: false });
      return handleResult('getCycleTransactions', { data, error }, () =>
        memory.getCycleTransactions(userId, cycleStart)
      ) || [];
    },
    () => memory.getCycleTransactions(userId, cycleStart)
  );
}

async function logTransaction(userId, amount, description = 'Spend', category = 'other') {
  return runStorage(
    'logTransaction',
    async () => {
      const { data, error } = await supabase
        .from('transactions')
        .insert({
          user_id: userId,
          amount: Math.abs(Number(amount)),
          description,
          category,
        })
        .select()
        .single();
      return handleResult('logTransaction', { data, error }, () =>
        memory.logTransaction(userId, amount, description)
      );
    },
    () => memory.logTransaction(userId, amount, description)
  );
}

// ============================================================
// DEBTS
// ============================================================

async function getDebts(userId) {
  return runStorage(
    'getDebts',
    async () => {
      const { data, error } = await supabase
        .from('debts')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: true });
      return handleResult('getDebts', { data, error }, () =>
        memory.getDebts(userId)
      ) || [];
    },
    () => memory.getDebts(userId)
  );
}

async function addDebt(userId, name, balance, interestRate = 0) {
  return runStorage(
    'addDebt',
    async () => {
      const { data, error } = await supabase
        .from('debts')
        .insert({
          user_id: userId,
          name,
          balance: Number(balance),
          interest_rate: Number(interestRate),
        })
        .select()
        .single();
      return handleResult('addDebt', { data, error }, () =>
        memory.addDebt(userId, name, balance, interestRate)
      );
    },
    () => memory.addDebt(userId, name, balance, interestRate)
  );
}

// ============================================================
// GOALS
// ============================================================

async function getGoals(userId) {
  return runStorage(
    'getGoals',
    async () => {
      const { data, error } = await supabase
        .from('goals')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: true });
      return handleResult('getGoals', { data, error }, () =>
        memory.getGoals(userId)
      ) || [];
    },
    () => memory.getGoals(userId)
  );
}

async function addGoal(userId, name, targetAmount) {
  return runStorage(
    'addGoal',
    async () => {
      const { data, error } = await supabase
        .from('goals')
        .insert({
          user_id: userId,
          name,
          target_amount: Number(targetAmount),
          current_amount: 0,
        })
        .select()
        .single();
      return handleResult('addGoal', { data, error }, () =>
        memory.addGoal(userId, name, targetAmount)
      );
    },
    () => memory.addGoal(userId, name, targetAmount)
  );
}

async function addGoalContribution(userId, goalName, amount) {
  return runStorage(
    'addGoalContribution',
    async () => {
      const goals = await getGoals(userId);
      const goal = goals.find(
        (g) => g.name.toLowerCase() === goalName.toLowerCase()
      );
      if (!goal) return null;
      const { data, error } = await supabase
        .from('goals')
        .update({
          current_amount: (Number(goal.current_amount) || 0) + Number(amount),
          updated_at: new Date().toISOString(),
        })
        .eq('id', goal.id)
        .select()
        .single();
      return handleResult('addGoalContribution', { data, error }, () =>
        memory.addGoalContribution(userId, goalName, amount)
      );
    },
    () => memory.addGoalContribution(userId, goalName, amount)
  );
}

// ============================================================
// ANALYTICS
// ============================================================

async function trackEvent(phone, event, properties = {}, userId = null) {
  // Fire and forget — never block the main flow
  runStorage(
    'trackEvent',
    async () => {
      await supabase.from('analytics').insert({
        phone,
        user_id: userId,
        event,
        properties,
      });
    },
    () => {
      memoryAnalytics.push({
        phone,
        event,
        properties,
        created_at: new Date().toISOString(),
      });
    }
  ).catch(() => {}); // Silently ignore analytics failures
}

// ============================================================
// SCHEDULER SUPPORT
// ============================================================

async function getAllActiveUsers() {
  return runStorage(
    'getAllActiveUsers',
    async () => {
      const { data, error } = await supabase
        .from('users')
        .select('*')
        .eq('onboarding_state', 'complete');
      return handleResult('getAllActiveUsers', { data, error }, () =>
        memory.getAllActiveUsers()
      ) || [];
    },
    () => memory.getAllActiveUsers()
  );
}

async function getUsersForRenewalReminder() {
  const threeDaysFromNow = new Date();
  threeDaysFromNow.setDate(threeDaysFromNow.getDate() + 3);
  const start = new Date(threeDaysFromNow);
  start.setHours(0, 0, 0, 0);
  const end = new Date(threeDaysFromNow);
  end.setHours(23, 59, 59, 999);

  return runStorage(
    'getUsersForRenewalReminder',
    async () => {
      const { data, error } = await supabase
        .from('users')
        .select('*')
        .eq('plan', 'premium')
        .gte('premium_until', start.toISOString())
        .lte('premium_until', end.toISOString());
      return handleResult('getUsersForRenewalReminder', { data, error }, () =>
        memory.getUsersForRenewalReminder()
      ) || [];
    },
    () => memory.getUsersForRenewalReminder()
  );
}

function getStorageMode() {
  return useMemory ? 'memory' : 'supabase';
}

module.exports = {
  supabase,
  getStorageMode,
  setSupabaseReady,
  getConversationStep,
  setConversationStep,
  normalizePhone,
  getUserByPhone,
  createUser,
  getOrCreateUser,
  updateUser,
  touchActivity,
  isPremium,
  activatePremium,
  activateTestPremium,
  // Conversation memory
  saveConversationMessage,
  getConversationHistory,
  clearConversationHistory,
  // Streaks and scores
  updateStreak,
  updateHealthScore,
  // Transactions
  getCycleTransactions,
  logTransaction,
  // Debts
  getDebts,
  addDebt,
  // Goals
  getGoals,
  addGoal,
  addGoalContribution,
  // Analytics
  trackEvent,
  // Scheduler
  getAllActiveUsers,
  getUsersForRenewalReminder,
};