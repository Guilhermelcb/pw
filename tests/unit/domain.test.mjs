import { test } from 'vitest';
import * as model from '../../packages/domain/model.ts';
import * as gis from '../../packages/domain/gis.ts';
import * as history from '../../packages/domain/history.ts';
import * as sample from '../../packages/domain/sandbox.ts';
import { cases } from '../domain-cases.mjs';
for (const [name, run] of Object.entries(cases({ model, gis, history, sample }))) test(name, run);
