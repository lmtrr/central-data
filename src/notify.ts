export interface NotifySettings {
  enabled?: boolean;
  thresholdSec?: number;
}

export function shouldNotify(
  durationMs: number,
  settings: NotifySettings | undefined,
  focused: boolean,
  active: boolean,
): boolean {
  if (settings?.enabled === false) return false;
  if (durationMs <= (settings?.thresholdSec ?? 60) * 1000) return false;
  return !focused || !active;
}
