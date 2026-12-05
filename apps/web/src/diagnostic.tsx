import React from 'react';
import { correctiveAction } from '../../../packages/domain/diagnostics.js';

/** The corrective action for a diagnostic code, shown under the problem it explains. */
export function Fix({ code }: { code?: string }) {
  const action = correctiveAction(code);
  return action ? <small className="fix"> What to do: {action}</small> : null;
}
