import type { AgentChoice } from '@jeko/shared';
import { storage } from '../core/storage';

/** Primo task della chat essenziale in corso. */
export const CHAT_ROOT_KEY = 'chat';
/** Modello e ragionamento scelti per la chat essenziale. */
export const CHAT_AGENT_KEY = 'chat.agent';

/** Modello e ragionamento salvati per la chat; `{}` se assenti o illeggibili. */
export function savedAgent(): AgentChoice {
  try {
    const v: unknown = JSON.parse(storage.get(CHAT_AGENT_KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as AgentChoice) : {};
  } catch {
    return {};
  }
}
