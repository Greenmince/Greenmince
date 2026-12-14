import SchedulingFence from '../../models/SchedulingFence.js';
import { AppError } from '../AppError.js';

// The neutral singleton is initialized outside user transactions so concurrent first writers
// converge on the unique _id. Every business mutation then writes it inside its transaction.
export async function ensureSchedulingFence() {
  if (await SchedulingFence.exists({ _id: 'scheduling' })) return;
  try {
    await SchedulingFence.create({ _id: 'scheduling', version: 0 });
  } catch (error) {
    if (error?.code !== 11000) throw error;
  }
}

export async function writeSchedulingFence(session, expectedVersion) {
  const result = await SchedulingFence.updateOne(
    { _id: 'scheduling', ...(expectedVersion !== undefined ? { version: expectedVersion } : {}) },
    { $inc: { version: 1 } },
    { session, runValidators: true },
  );
  if (result.matchedCount !== 1) {
    if (expectedVersion !== undefined) {
      throw new AppError('Scheduling data changed; reload and retry.', 409, 'SCHEDULING_CONFLICT');
    }
    throw new Error('Scheduling coordination fence is unresolved.');
  }
  return result;
}
