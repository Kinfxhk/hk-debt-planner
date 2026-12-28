import { migrateLegacyBackup, type PlannerState } from './debtMath.ts';

const STORAGE_KEY = 'hk-debt-planner-v1';

export function serializeBackup(state: PlannerState): string {
  return JSON.stringify({ version: 1, ...state });
}

// No mount-time writes. An unreadable record stays protected until explicit replacement.
export function loadPlanner(read = () => localStorage.getItem(STORAGE_KEY)) {
  try {
    const raw = read();
    if (raw === null) return { state: null, protected: false };
    const state = migrateLegacyBackup(JSON.parse(raw));
    return { state, protected: state === null };
  } catch {
    return { state: null, protected: true };
  }
}

export function savePlanner(
  state: PlannerState,
  protectedRecord: boolean,
  write = (value: string) => localStorage.setItem(STORAGE_KEY, value),
) {
  if (protectedRecord) return 'protected';
  try {
    write(serializeBackup(state));
    return 'saved';
  } catch {
    return 'failed';
  }
}
