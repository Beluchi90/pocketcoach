/**
 * Legacy in-memory state (deprecated).
 * Conversation state now lives in Supabase users.onboarding_state via supabase.js.
 * Kept for reference; not used by index.js.
 */

const states = new Map();

function getOrCreateState(phone) {
  if (!states.has(phone)) {
    states.set(phone, {
      step: 'awaiting_name',
      data: {
        name: null,
        monthly_income: null,
        payday_day: null,
        fixed_expenses: [],
      },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
  }
  return states.get(phone);
}

function setStep(phone, step) {
  const s = getOrCreateState(phone);
  s.step = step;
  s.updated_at = new Date().toISOString();
  return s;
}

function mergeData(phone, patch) {
  const s = getOrCreateState(phone);
  s.data = { ...s.data, ...patch };
  s.updated_at = new Date().toISOString();
  return s;
}

function reset(phone) {
  states.delete(phone);
}

module.exports = {
  getOrCreateState,
  setStep,
  mergeData,
  reset,
  _states: states,
};

